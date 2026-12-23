import { expect, test } from "vitest";
import type { RowDataPacket } from "mysql2";
import type { EncounterHistory } from "shared/DTO/encounterHistory.js";
import type { EncounterCombatStats } from "shared/DTO/combatStats.js";
import type { RosterRequest } from "shared/domain/encounters/dnd5e/combat/rosterRequest.js";
import { publicIdentities, type PublicIdentityEdit } from "shared/domain/encounters/dnd5e/publicIdentity.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { reserveEntries, resolvePlacement } from "shared/domain/encounters/dnd5e/combat/reserves.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import type { SlotId } from "shared/domain/encounters/dnd5e/combat/rosterTypes.js";
import { forecastChange } from "shared/domain/encounters/dnd5e/combat/turnForecast.js";
import { currentSlot, turnSlots, turnStatus } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import snapshots from "src/api/encounters/dnd5e/dnd5eEncounterSnapshotsModel.js";
import encounterService from "src/api/encounters/encounterService.js";
import actionModel from "src/api/encounters/history/actionModel.js";
import { dnd5ePool } from "src/db.js";
import { addEntity, damage, turnRequest } from "../../fixtures/encounters.js";
import { createCampaign, createGm, createPlayer } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";
import { asOlderServer } from "../../support/olderWithdrawals.js";
import { scriptedEncounterClient } from "../../support/scriptedEncounterClient.js";
import { emitWithAck, startSocketServer } from "../../support/socket.js";

async function table({ start = true } = {}) {
  const http = createHttpAgent();
  const host = await createGm();
  const player = await createPlayer();
  const campaign = await createCampaign(host.user, { members: [player.user] });
  const id = await encounterService.insertEncounter("dnd5e", {
    system_id: await encounterService.getSystemId("dnd5e"), campaign_id: campaign.id, name: "Pass", gm_notes: [],
  }, host.user);
  async function template(name: string, campaignId = campaign.id, role: "creature" | "pc" = "creature", dex?: number) {
    const response = await asToken(http.post(`/api/dnd5e/entities?campaignId=${campaignId}`), host.token)
      .send({ data: { name, role, hp: 10, ...(dex !== undefined && { abilityScores: { str: 10, dex, con: 10, int: 10, wis: 10, cha: 10 } }) }, placement: { campaignIds: [campaignId], hidden: false } }).expect(201);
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
    ...(start ? [{ type: "startCombat", values: {} } as const] : [])]);
  // Players cannot open a board in preparation, so the second client is then another session of the GM.
  const member = await scriptedEncounterClient(await server.connect("/encounter", (start ? player : host).token), id, "Player");
  const stored = async () => (await snapshots.getSnapshot(id))!;
  const journal = async () => actionModel.listAfter((await actionModel.currentRun(id, dnd5ePool))!, 0, dnd5ePool);
  /** The scout, instance 0, is the player's. Nobody controls anyone else here. */
  const advance = async () => {
    const [{ runId }] = await journal();
    const { memberIds } = currentSlot(rosterState(gm.state))!;
    await gm.send(turnRequest(gm.state, runId, memberIds.map(id => id ? { controllerUserIds: [], controllerRevision: 0 } : { controllerUserIds: [player.user.id], controllerRevision: 1 })));
  };
  const membership = async () => (await dnd5ePool.execute<RowDataPacket[]>(
    "SELECT entity_id, copies FROM core.encounter_entities WHERE encounter_id = ? ORDER BY entity_id", [id],
  ))[0];
  const roster = (command: RosterRequest): DnD5eEncounterEvent =>
    ({ type: "roster", values: { expectedVersion: gm.state.version, command } });
  const refuseAt = async (client: typeof gm, baseVersion: number | undefined, ...requestedEvents: unknown[]) => {
    const ack = await emitWithAck(client.socket, "encounter:request", { encounterId: id, requestId: crypto.randomUUID(), requestedEvents, ...(baseVersion !== undefined && { baseVersion }) });
    expect(ack).toMatchObject({ success: false });
    return (ack as { error: string }).error;
  };
  const refuse = (client: typeof gm, ...requestedEvents: unknown[]) => refuseAt(client, undefined, ...requestedEvents);
  const path = `/api/dnd5e/encounters/${id}`;
  const stats = async () => (await asToken(http.get(path + "/stats"), host.token).expect(200)).body as EncounterCombatStats;
  async function correct(version: number) {
    const history = (await asToken(http.get(path + "/history"), host.token).expect(200)).body as EncounterHistory;
    const correction = history.entries.find(entry => entry.version === version)?.correction;
    if (!correction?.ok) throw new Error(`Correction refused: ${correction?.reason}`);
    await gm.send({ type: "history", values: correction.preview });
  }
  return { gm, member, player, archer, scout, advance, roster, refuse, refuseAt, stored, journal, membership, correct, stats, host, template, foreignPc };
}

test("Two players with different totals join only on a chosen one, over the socket and in either direction", async () => {
  const { gm, roster, refuse, stored, foreignPc, archer } = await table({ start: false });
  const [first, second] = [await foreignPc(), await foreignPc()];
  await first.enroll();
  await second.enroll();
  // 0 is a scout, 1 and 2 are the players, 3 is a companion.
  await gm.send([addEntity(first.templateId), addEntity(second.templateId), addEntity(archer)]);
  await gm.send([roster({ type: "initiative", instanceId: 1, initiative: 0 }), roster({ type: "initiative", instanceId: 2, initiative: 12 })]);
  await gm.send([roster({ type: "group", memberIds: [2, 3], name: "Escort", rollerId: 3 })]);
  await gm.send([roster({ type: "group", memberIds: [1, 0], name: "Vanguard", rollerId: 0 })]);
  const scores = async () => (await stored()).entityStates.map(row => row.initiativeEntered ? row.initiative : null);
  expect(await scores()).toEqual([0, 0, 12, 12]);
  await refuse(gm, roster({ type: "join", groupId: 1, memberIds: [1, 0] }));
  await refuse(gm, roster({ type: "join", groupId: 2, memberIds: [2, 3] }));
  expect(await scores()).toEqual([0, 0, 12, 12]);
  await gm.send([roster({ type: "join", groupId: 1, memberIds: [1, 0], initiative: 0 })]);
  expect(await scores()).toEqual([0, 0, 0, 0]);
});

test.each(["split", "removal"] as const)("After the %s of the creature that rolled, one with a known Dexterity rolls next", async how => {
  const { gm, roster, stored, template } = await table({ start: false });
  const captain = await template("Captain", undefined, "creature", 14);
  const scout = await template("Fast scout", undefined, "creature", 16);
  const statue = await template("Statue");
  // As an import without scores leaves it. The sheet itself always saves one.
  await dnd5ePool.execute("UPDATE dnd5e.entities SET ability_scores = JSON_REMOVE(ability_scores, '$.dex') WHERE id = ?", [statue]);
  await gm.send([addEntity(captain), addEntity(statue), addEntity(scout)]);
  await gm.send([roster({ type: "group", memberIds: [1, 2, 3], name: "Gate", rollerId: 1 })]);
  await gm.send(how === "split" ? [roster({ type: "split", memberIds: [1] })] : [{ type: "removeEntity", values: { instanceId: 1 } }]);
  expect((await stored()).roster!.groups).toMatchObject([{ memberIds: [2, 3], rollerId: 3 }]);
  await gm.send([roster({ type: "initiative", instanceId: 2, initiative: null, roll: "missing" })]);
  const rolled = (await stored()).entityStates.filter(row => row.templateId !== captain && row.instanceId !== 0);
  expect(rolled.every(row => row.initiativeEntered && row.initiative >= 4 && row.initiative <= 23)).toBe(true);
});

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
  expect(deployed.roster?.schedule).toMatchObject({ remaining: [], actNext: ["group:1"] });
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
  const { gm, member, archer, advance, roster, refuse, refuseAt, stored, stats } = await table();
  await gm.send([roster({ type: "add", templateId: archer }), roster({ type: "add", templateId: archer }),
    roster({ type: "edit", instanceId: 1, affiliation: "party" })]);
  // Both have acted, so they may still come to share a turn in play.
  await advance();
  await advance();
  await gm.send(roster({ type: "group", name: "Pair", memberIds: [0, 1], rollerId: 0 }));
  const roll = { type: "setInitiative", values: { targetId: 0, initiative: 22 } };
  const before = await stored();
  await refuse(member, roll);
  await refuse(member, roster({ type: "split", memberIds: [0] }));
  await refuse(member, { type: "nextTurn", values: {} });
  expect(await stored()).toEqual(before);
  await asOlderServer(() => gm.send(roster({ type: "park", memberIds: [0] })));
  const parked = await stored();
  await refuse(member, damage(1, 1));
  await refuse(member, roll);
  await refuse(gm, damage(0, 10));
  expect(await refuseAt(gm, gm.state.version, { type: "moveToGrave", values: { targetId: 0 } })).toMatch(/Deploy this member/);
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
  await asOlderServer(() => gm.send(park()));
  const parked = await stored();
  expect(parked.entityStates[1]).toMatchObject({ templateId, inReserve: true });
  await leave();
  await refuse(gm, deploy());
  expect(await stored()).toEqual(parked);
  await enroll();
  await gm.send(deploy());
  expect((await stored()).entityStates[1]).toMatchObject({ templateId, inReserve: false });

  await asOlderServer(() => gm.send(park()));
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

test("Two scouts sent from 14 to 7 act at 7 this round and come back exactly, and a finished group splits without another turn", async () => {
  const { gm, member, archer, advance, roster, refuse, stored, correct } = await table({ start: false });
  // Watch 18, Scout A 14 (#2, #3 and #7), Elara 10, Scout B 7, Sable 6.
  await gm.send([1, 2, 3, 4, 5, 6, 7].map(() => addEntity(archer)));
  await gm.send([[0, 10], [1, 18], [2, 14], [3, 14], [4, 7], [5, 7], [6, 6], [7, 14]]
    .map(([instanceId, initiative]) => roster({ type: "initiative", instanceId, initiative })));
  await gm.send(roster({ type: "group", memberIds: [2, 3, 7], name: "Scout A", rollerId: 2 }));
  await gm.send(roster({ type: "group", memberIds: [4, 5], name: "Scout B", rollerId: 4 }));
  await gm.send({ type: "startCombat", values: {} });
  const before = await stored();
  await gm.send(roster({ type: "join", groupId: 2, memberIds: [2, 7] }));
  const moved = rosterState(await stored());
  expect(places(moved)).toEqual(["actor:1", "group:1", "actor:0", "group:2", "actor:6"]);
  expect([moved.roster.groups.map(group => group.memberIds), moved.entityStates.map(row => row.initiative)])
    .toEqual([[[3], [4, 5, 2, 7]], [10, 18, 7, 14, 7, 7, 6, 7]]);
  expect(moved.roster.schedule.remaining).toEqual(["group:1", "actor:0", "group:2", "actor:6"]);
  await member.waitForVersion(gm.state.version);
  expect(member.state).toEqual(gm.state);
  await correct(moved.version);
  expect((await stored()).entityStates).toEqual(before.entityStates);
  expect([places(await stored()), rosterState(await stored()).roster.schedule]).toEqual([places(before), rosterState(before).roster.schedule]);
  await correct(moved.version);
  expect((await stored()).entityStates).toEqual(moved.entityStates);
  // Another session of the GM moved first, so a review of the older board changes nothing.
  await refuse(gm, { type: "roster", values: { expectedVersion: before.version, command: { type: "split", memberIds: [4] } } });
  expect((await stored()).version).toBe(gm.state.version);
  for (let turn = 0; turn < 4; turn++) await advance();
  expect(currentSlot(rosterState(gm.state))?.id).toBe("actor:6");
  await gm.send(roster({ type: "split", memberIds: [4] }));
  const split = rosterState(await stored());
  expect(places(split)).toEqual(["actor:1", "group:1", "actor:0", "group:2", "actor:4", "actor:6"]);
  expect(split.entityStates[4]).toMatchObject({ initiative: 7, initiativeEntered: true });
  expect(turnStatus(split, "actor:4")).toBe("spent");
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
  expect(ack).toEqual({ success: false, error: "Scout has acted and Pack is waiting. Changing who shares these turns now would cost Pack a turn. Try again after Pack acts." });
  expect(await stored()).toEqual(before);
  expect(await journal()).toHaveLength(actions);
});

test("A second turn is added, reversed in its tie, corrected, undone and removed over the socket, and both boards agree", async () => {
  const { gm, member, roster, refuse, stored, journal, correct, template, archer } = await table();
  const captain = await template("Captain", undefined, "creature", 15);
  const iris = await template("Iris", undefined, "creature", 14);
  // The scout acts at 10 as 0. The captain has passed at 22 as 1, and Iris is still to come at 8 as 2.
  await gm.send([addEntity(captain), addEntity(iris), addEntity(archer)]);
  await gm.send([roster({ type: "initiative", instanceId: 1, initiative: 22 }), roster({ type: "initiative", instanceId: 2, initiative: 8 })]);
  const positions = (board = gm.state) => turnSlots(rosterState(board)).map(slot => slot.id);
  const settled = async () => {
    await member.waitForVersion(gm.state.version);
    expect(member.state).toEqual(gm.state);
    expect(await stored()).toEqual(gm.state);
    return positions();
  };
  const reasons = async (command: RosterRequest) => {
    const before = await stored();
    const ack = await emitWithAck(gm.socket, "encounter:request", { encounterId: before.id, requestId: crypto.randomUUID(), requestedEvents: [roster(command)] });
    expect(ack).toMatchObject({ success: false });
    expect(await stored()).toEqual(before);
    return (ack as { error: string }).error;
  };
  await gm.send(roster({ type: "addTurn", instanceId: 1, initiative: 8 }));
  // DEX 15 goes ahead of 14 at 8, and the record keeps that place for a replay without any sheet.
  expect(await settled()).toEqual(["actor:1", "actor:0", "extra:1", "actor:2", "actor:3"]);
  expect((await journal()).at(-1)!.appliedEvents).toEqual([{ type: "rosterChange",
    values: { type: "addTurn", instanceId: 1, initiative: 8, before: "actor:2" } }]);
  const stale = roster({ type: "initiative", instanceId: 1, initiative: 30, extra: true });
  await gm.send(roster({ type: "order", positions: ["actor:1", "actor:0", "actor:2", "extra:1", "actor:3"] }));
  expect(await settled()).toEqual(["actor:1", "actor:0", "actor:2", "extra:1", "actor:3"]);
  const reversed = gm.state.version;

  // Prepared before the reversal, by a player, or with fields only the server fills in.
  await refuse(gm, stale);
  await refuse(member, roster({ type: "removeTurn", instanceId: 1 }));
  await refuse(gm, roster({ type: "addTurn", instanceId: 2, initiative: 8, before: null } as RosterRequest));
  await refuse(gm, roster({ type: "order", positions: ["actor:1", "actor:0", "actor:2", "actor:3"] }));
  expect(await reasons({ type: "group", memberIds: [1, 2], name: "Pair", rollerId: 1 })).toContain("Captain");
  await gm.send(roster({ type: "group", memberIds: [2, 3], name: "Watch", rollerId: 2 }));
  expect(await reasons({ type: "join", memberIds: [1], groupId: 1 })).toContain("Captain");
  expect(await reasons({ type: "addTurn", instanceId: 2, initiative: 3 })).toMatch(/Iris.*Watch/);
  await correct(gm.state.version);

  await correct(reversed);
  expect(await settled()).toEqual(["actor:1", "actor:0", "extra:1", "actor:2", "actor:3"]);
  await correct(reversed);
  expect(await settled()).toEqual(["actor:1", "actor:0", "actor:2", "extra:1", "actor:3"]);
  await gm.send(roster({ type: "removeTurn", instanceId: 1 }));
  expect(await settled()).toEqual(["actor:1", "actor:0", "actor:2", "actor:3"]);
  await correct(gm.state.version);
  expect(await settled()).toEqual(["actor:1", "actor:0", "actor:2", "extra:1", "actor:3"]);

  // Both turns wait together and come back in the normal order only.
  await asOlderServer(() => gm.send(roster({ type: "park", memberIds: [1] })));
  expect(await reasons({ type: "deploy", memberIds: [1], hidden: false, timing: "actNext" })).toContain("Captain");
  await gm.send(roster({ type: "deploy", memberIds: [1], hidden: false, timing: "normal" }));
  expect(await settled()).toEqual(["actor:1", "actor:0", "actor:2", "extra:1", "actor:3"]);
  gm.socket.disconnect();
  await gm.reconnect();
  expect(await stored()).toEqual(gm.state);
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

test("Turns shared, split and joined in preparation resolve once on the server, refuse a stale or unanswered choice and reopen as saved", async () => {
  const { gm, member, archer, scout, roster, refuse, stored, foreignPc } = await table({ start: false });
  const pc = await foreignPc();
  await pc.enroll();
  // 0 to 3 are three scouts and an archer. 4 is the player character.
  await gm.send([addEntity(scout), addEntity(scout), addEntity(archer), addEntity(pc.templateId)]);
  const ids = [3, 0, 1, 2];
  const total = (instanceId: number, initiative: number) => roster({ type: "initiative", instanceId, initiative });
  await gm.send([total(3, 0), total(0, 7), total(1, 11), roster({ type: "edit", instanceId: 4, affiliation: "party" })]);
  const share = { type: "group", memberIds: ids, name: "Group 1", rollerId: 0 } as const;
  await refuse(gm, roster(share));
  await refuse(gm, roster({ ...share, initiative: 9 }));
  const late = roster({ ...share, initiative: 7 });
  await gm.send([roster({ ...share, initiative: 0 })]);
  await refuse(gm, late);
  const read = async () => {
    const at = await stored();
    return { scores: at.entityStates.map(row => row.initiativeEntered ? row.initiative : null), groups: at.roster!.groups };
  };
  expect(await read()).toMatchObject({ scores: [0, 0, 0, 0, null], groups: [{ rollerId: 0, memberIds: ids }] });

  await gm.send([roster({ type: "split", memberIds: [0] })]);
  expect(await read()).toMatchObject({ scores: [null, 0, 0, 0, null], groups: [{ rollerId: 1, memberIds: [3, 1, 2] }] });

  // The companion's 16 gives way to the player's missing result, no NPC rolls for it, and the table's 0 stays.
  await gm.send([total(0, 16)]);
  await gm.send([roster({ type: "group", memberIds: [4, 0], name: "Escort", rollerId: 0 })]);
  expect((await read()).scores).toEqual([null, 0, 0, 0, null]);
  await refuse(gm, roster({ type: "initiative", instanceId: 4, initiative: null, roll: "reroll" }));
  await gm.send([total(4, 0)]);
  expect((await read()).scores).toEqual([0, 0, 0, 0, 0]);
  const saved = await stored();
  expect(saved.entityStates.map(row => row.affiliation)).toEqual(["enemy", "enemy", "enemy", "enemy", "party"]);

  // The other client replayed every recorded change. A fresh join reads the saved board.
  await member.waitForVersion(saved.version);
  expect(member.state).toEqual(saved);
  gm.socket.disconnect();
  await gm.reconnect();
  expect(gm.state).toEqual(saved);
});

const places = (board: Parameters<typeof rosterState>[0]) => turnSlots(rosterState(board)).map(slot => slot.id);

test("A typed total takes its place in the tie in the same operation, and a later score leaves a deliberate order alone", async () => {
  const { gm, roster, stored, template } = await table({ start: false });
  // The scout, with Dexterity 10, is 0.
  await gm.send([addEntity(await template("Iris", undefined, "creature", 14)), addEntity(await template("Hound", undefined, "creature", 16))]);
  await gm.send([roster({ type: "initiative", instanceId: 1, initiative: 12 }), roster({ type: "initiative", instanceId: 0, initiative: 12 }),
    roster({ type: "initiative", instanceId: 2, initiative: 5 })]);
  const version = gm.state.version;
  const saved = async () => {
    const board = await stored();
    expect(board).toEqual(gm.state);
    return [board.version - version, places(board)];
  };
  await gm.send(roster({ type: "addTurn", instanceId: 2, initiative: 12 }));
  expect(await saved()).toEqual([1, ["extra:2", "actor:1", "actor:0", "actor:2"]]);

  const reversed: SlotId[] = ["actor:1", "actor:0", "extra:2", "actor:2"];
  await gm.send(roster({ type: "order", positions: reversed }));
  // The main turn of the same creature gets another score, then the same total is saved again.
  await gm.send(roster({ type: "initiative", instanceId: 2, initiative: 6 }));
  await gm.send(roster({ type: "initiative", instanceId: 2, initiative: 12, extra: true }));
  expect(await saved()).toEqual([4, reversed]);
  // A manual order later in one request has the last word over the scores before it.
  await gm.send([roster({ type: "initiative", instanceId: 2, initiative: 12 }), roster({ type: "order", positions: ["actor:0", "actor:1", "actor:2", "extra:2"] })]);
  expect(await saved()).toEqual([5, ["actor:0", "actor:1", "actor:2", "extra:2"]]);
});

test("Tied arrivals are placed before their turns are decided, as the preview showed, and come back to the order they left", async () => {
  const { gm, member, roster, refuse, stored, template } = await table({ start: false });
  const iris = await template("Iris", undefined, "creature", 14);
  const hound = await template("Hound", undefined, "creature", 16);
  await gm.send([addEntity(iris), addEntity(hound)]);
  await gm.send(roster({ type: "park", memberIds: [2] }));
  await gm.send([roster({ type: "initiative", instanceId: 1, initiative: 14 }), roster({ type: "initiative", instanceId: 2, initiative: 14 }),
    roster({ type: "addTurn", instanceId: 2, initiative: 14 }), { ...roster({ type: "initiative", instanceId: 0, initiative: 20 }) }]);
  await gm.send({ type: "startCombat", values: {} });
  const facts = new Map([[iris, { role: "creature" as const, dexterity: 14 }], [hound, { role: "creature" as const, dexterity: 16 }]]);
  const { runId } = (await actionModel.currentRun(gm.state.id, dnd5ePool))!;
  const next = () => gm.send(turnRequest(gm.state, runId, [{ controllerUserIds: [], controllerRevision: 0 }]));
  await gm.send(roster({ type: "initiative", instanceId: 0, initiative: 14 }));
  await gm.send(roster({ type: "order", positions: ["actor:0", "actor:1"] }));
  // The scout is under a player's control, so hand its turn over by removing it from the count.
  await gm.send({ type: "moveToGrave", values: { targetId: 0 } });
  expect(rosterState(gm.state).roster.schedule.occurrence?.position).toBe("actor:1");

  const deploy: Extract<RosterRequest, { type: "deploy" }> = { type: "deploy", memberIds: [2], hidden: false, timing: "normal" };
  await refuse(gm, roster({ ...deploy, positions: ["actor:1", "actor:2", "extra:2"] } as RosterRequest));
  const preview = forecastChange(rosterState(gm.state), deploy, facts)!;
  await gm.send(roster(deploy));
  expect(places(gm.state)).toEqual(["actor:2", "extra:2", "actor:1"]);
  // Both places were passed when Iris began, so neither is owed a turn this round.
  expect((["actor:2", "extra:2"] as const).map(id => turnStatus(rosterState(gm.state), id))).toEqual(["spent", "spent"]);
  expect([places(preview), preview.roster.schedule]).toEqual([places(gm.state), rosterState(gm.state).roster.schedule]);
  await next();
  expect([gm.state.currentRound, rosterState(gm.state).roster.schedule.occurrence?.position]).toEqual([2, "actor:2"]);

  // At 18 the tie at 12 is hound's second turn, Iris, hound's main turn.
  await gm.send([roster({ type: "initiative", instanceId: 1, initiative: 12 }), roster({ type: "initiative", instanceId: 2, initiative: 12, extra: true }),
    roster({ type: "initiative", instanceId: 2, initiative: 12 })]);
  await gm.send(roster({ type: "order", positions: ["extra:2", "actor:1", "actor:2"] }));
  await gm.send({ type: "moveToGrave", values: { targetId: 2 } });
  await gm.send({ type: "restoreFromGrave", values: { targetId: 2, hp: 5 } });
  expect(places(gm.state)).toEqual(["extra:2", "actor:1", "actor:2"]);
  await member.waitForVersion(gm.state.version);
  expect(member.state).toEqual(gm.state);
  expect(await stored()).toEqual(gm.state);
});

test("A Restore reviewed on an older board is refused without a write, and one on the current board is recorded plainly", async () => {
  const { gm, refuse, refuseAt, roster, stored, journal, archer } = await table();
  await gm.send(addEntity(archer));
  await gm.send(roster({ type: "initiative", instanceId: 1, initiative: 4 }));
  await gm.send({ type: "moveToGrave", values: { targetId: 1 } });
  const reviewed = gm.state.version;
  const restore = (expectedVersion: number): DnD5eEncounterEvent => ({ type: "restoreFromGrave", values: { targetId: 1, hp: 6, expectedVersion } });
  await gm.send(roster({ type: "initiative", instanceId: 0, initiative: 3 }));
  const before = await stored();
  await refuse(gm, restore(reviewed));
  await refuseAt(gm, gm.state.version, { type: "restoreFromGrave", values: { targetId: 1, hp: 6, positions: ["actor:0", "actor:1"] } });
  expect(await stored()).toEqual(before);
  await gm.send(restore(gm.state.version));
  expect((await stored()).entityStates[1]).toMatchObject({ inGrave: false, currentHp: 6 });
  expect((await journal()).at(-1)!.appliedEvents[0]).toEqual({ type: "restoreFromGrave", values: { targetId: 1, hp: 6 } });
});

test("A Move judged before the turn advanced, HP came back or death saves began is refused without a write, and one that names no board too", async () => {
  const { gm, foreignPc, archer, advance, refuseAt, stored } = await table();
  const { templateId, enroll } = await foreignPc();
  await enroll();
  await gm.send([addEntity(archer), addEntity(templateId)]);
  await gm.send({ type: "updateEncounterSettings", values: { patch: { automation: { zeroHpTransfer: "manual" } } } });
  await gm.send([damage(1, 10), damage(2, 10), { type: "setDeathSaves", values: { targetId: 2, successes: 0, failures: 3 } }]);
  const move = (targetId: number): DnD5eEncounterEvent => ({ type: "moveToGrave", values: { targetId } });
  const since: [number, () => Promise<void>][] = [
    [1, advance],
    [1, () => gm.send({ type: "heal", values: { targetId: 1, amount: 4 } })],
    // Dead was one press. Taking a failure back makes it a character that is still rolling.
    [2, () => gm.send({ type: "setDeathSaves", values: { targetId: 2, successes: 0, failures: 2 } })],
  ];
  for (const [targetId, happens] of since) {
    const judged = gm.state.version;
    await happens();
    const before = await stored();
    expect(await refuseAt(gm, judged, move(targetId))).toMatch(/The encounter changed/);
    expect(await refuseAt(gm, undefined, move(targetId))).toMatch(/The encounter changed/);
    expect(await stored()).toEqual(before);
  }
  // A reminder is the GM's own note, so it takes back no judgment.
  const judged = gm.state.version;
  await gm.send({ type: "schedule", values: { type: "create", id: 1, plan: { text: "Rain", round: 5, repeat: false, count: null, side: "start" } } });
  await gm.send(move(1), judged);
  expect((await stored()).entityStates[1]).toMatchObject({ inGrave: true, burial: { version: judged + 2, round: 1, automatic: false } });
});

test("1615 · 0 and the maximum are the bounds of a Restore, and one above it changes neither HP nor maximum, also after a reload", async () => {
  const { gm, member, archer, refuseAt, stored } = await table();
  await gm.send(addEntity(archer));
  const restore = (hp: number): DnD5eEncounterEvent => ({ type: "restoreFromGrave", values: { targetId: 1, hp } });
  for (const hp of [0, 10]) {
    await gm.send({ type: "moveToGrave", values: { targetId: 1 } });
    const before = await stored();
    expect(await refuseAt(gm, gm.state.version, restore(11))).toBe("Maximum 10 HP. Change maximum HP separately.");
    expect(await stored()).toEqual(before);
    await gm.send(restore(hp));
    expect((await stored()).entityStates[1]).toMatchObject({ currentHp: hp, maxHp: 10, inGrave: false });
  }
  // Another client lowers the maximum while the form is open.
  await gm.send({ type: "moveToGrave", values: { targetId: 1 } });
  const judged = gm.state.version;
  await gm.send({ type: "setHp", values: { targetId: 1, hp: 6 } });
  const lowered = await stored();
  expect(await refuseAt(gm, judged, restore(10))).toMatch(/The encounter changed/);
  expect(await refuseAt(gm, gm.state.version, restore(10))).toMatch(/^Maximum 6 HP/);
  expect(await stored()).toEqual(lowered);
  await gm.send(restore(6));
  await member.waitForVersion(gm.state.version);
  member.socket.disconnect();
  await member.reconnect();
  expect(member.state).toEqual(await stored());
  expect(member.state.entityStates[1]).toMatchObject({ currentHp: 6, maxHp: 6 });
});

test("1545 · Deployed at 17, buried before 12 and restored at 8, both scores stay, no turn is replayed and a running clock is counted once a round", async () => {
  const { gm, member, archer, advance, roster, stored } = await table({ start: false });
  // Elara 17 and Orin 8. The captain waits in reserve with 22 and a second turn at 12.
  await gm.send(addEntity(archer));
  await gm.send(roster({ type: "add", templateId: archer, inReserve: true }));
  await gm.send([[0, 17], [1, 8], [2, 22]].map(([instanceId, initiative]) => roster({ type: "initiative", instanceId, initiative })));
  await gm.send(roster({ type: "addTurn", instanceId: 2, initiative: 12 }));
  await gm.send({ type: "startCombat", values: {} });
  const status = () => (["actor:2", "extra:2"] as const).map(id => turnStatus(rosterState(gm.state), id));
  const mark = () => gm.state.effects?.applications[0];

  await gm.send(roster({ type: "deploy", memberIds: [2], hidden: false, timing: "normal" }));
  expect(currentSlot(rosterState(gm.state))?.id).toBe("actor:0");
  expect(rosterState(gm.state).roster.schedule.actNext).toEqual([]);
  expect(status()).toEqual(["spent", "waiting"]);
  await gm.send({ type: "effect", values: { type: "apply", source: 2, targets: [{ instanceId: 1 }],
    preset: { name: "Frost Mark", duration: { kind: "rounds", count: 2, anchor: "source", boundary: "end" } } } });
  const clock = mark()!.clock;

  await gm.send({ type: "moveToGrave", values: { targetId: 2 } });
  expect(currentSlot(rosterState(gm.state))?.id).toBe("actor:0");
  expect(mark()?.clock).toEqual(clock);
  await advance();
  expect(currentSlot(rosterState(gm.state))?.id).toBe("actor:1");
  await gm.send({ type: "restoreFromGrave", values: { targetId: 2, hp: 5 } });
  // 12 has passed too, so the return gives neither turn back.
  expect(currentSlot(rosterState(gm.state))?.id).toBe("actor:1");
  expect(status()).toEqual(["spent", "spent"]);
  expect(rosterState(gm.state).roster.schedule.actNext).toEqual([]);
  expect(gm.state.entityStates[2]).toMatchObject({ initiative: 22, currentHp: 5, inGrave: false });
  expect(rosterState(gm.state).roster.extraTurns).toEqual([expect.objectContaining({ instanceId: 2, initiative: 12 })]);
  expect(mark()?.clock).toEqual(clock);

  const taken: unknown[] = [];
  while (gm.state.currentRound < 4) {
    await advance();
    taken.push([gm.state.currentRound, currentSlot(rosterState(gm.state))!.id, mark()?.clock?.remaining ?? null]);
  }
  expect(taken).toEqual([
    [2, "actor:2", 2], [2, "actor:0", 1], [2, "extra:2", 1], [2, "actor:1", 1],
    [3, "actor:2", 1], [3, "actor:0", null], [3, "extra:2", null], [3, "actor:1", null], [4, "actor:2", null],
  ]);
  await member.waitForVersion(gm.state.version);
  expect(member.state).toEqual(await stored());
});

test("The last member of a group leaves it and gains a second turn in one operation, keeping its score and place", async () => {
  const { gm, refuse, roster, stored, template } = await table({ start: false });
  await gm.send([addEntity(await template("Iris", undefined, "creature", 14)), addEntity(await template("Hound", undefined, "creature", 16)),
    addEntity(await template("Rook", undefined, "creature", 18))]);
  await gm.send([1, 2, 3].map(instanceId => roster({ type: "initiative", instanceId, initiative: 12 })));
  // Whoever leaves a shared turn in preparation starts blank.
  await gm.send(roster({ type: "group", memberIds: [1, 2], name: "Watch", rollerId: 1 }));
  await gm.send(roster({ type: "split", memberIds: [2] }));
  // By hand, the lower Dexterity first.
  await gm.send(roster({ type: "order", positions: ["group:1", "actor:3", "actor:0", "actor:2"] }));
  await refuse(gm, roster({ type: "addTurn", instanceId: 1, initiative: 5 }));
  const { version } = gm.state;
  await gm.send([roster({ type: "split", memberIds: [1] }), roster({ type: "addTurn", instanceId: 1, initiative: 5 })]);
  const board = rosterState(await stored());
  expect([board.version, board.roster.groups, places(board)]).toEqual([version + 1, [], ["actor:1", "actor:3", "actor:0", "extra:1", "actor:2"]]);
  expect(board.entityStates[1]).toMatchObject({ initiative: 12, initiativeEntered: true });
});

test("A turn placed by hand ahead of the acting one keeps that place through the grave and the reserve", async () => {
  const { gm, member, archer, roster, refuse, refuseAt, stored, journal } = await table({ start: false });
  await gm.send([addEntity(archer), addEntity(archer)]);
  await gm.send([0, 1, 2].map(instanceId => roster({ type: "initiative", instanceId, initiative: 14 })));
  await gm.send(roster({ type: "order", positions: ["actor:0", "actor:1", "actor:2"] }));
  await gm.send({ type: "startCombat", values: {} });
  const order: SlotId[] = ["actor:1", "actor:2", "actor:0"];
  await gm.send(roster({ type: "order", positions: order }));
  const { remaining } = rosterState(gm.state).roster.schedule;
  expect(remaining).toEqual(["actor:1", "actor:2"]);

  const leaveAndReturn: [DnD5eEncounterEvent, () => DnD5eEncounterEvent][] = [
    [{ type: "moveToGrave", values: { targetId: 1 } }, () => ({ type: "restoreFromGrave", values: { targetId: 1, hp: 5 } })],
    [{ type: "damage", values: { targetId: 1, amount: 50 } }, () => ({ type: "restoreFromGrave", values: { targetId: 1, hp: 5 } })],
  ];
  for (const [leave, back] of leaveAndReturn) {
    await gm.send(leave);
    const left = (await journal()).at(-1)!.appliedEvents.at(-1);
    await gm.send(back());
    expect([places(gm.state), rosterState(gm.state).roster.schedule.remaining]).toEqual([order, remaining]);
    expect(left).toMatchObject({ type: "moveToGrave", values: { targetId: 1, shown: true } });
  }
  await asOlderServer(() => gm.send(roster({ type: "park", memberIds: [1] })));
  await gm.send(roster({ type: "deploy", memberIds: [1], hidden: false, timing: "normal" }));
  expect([places(gm.state), rosterState(gm.state).roster.schedule.remaining]).toEqual([order, remaining]);
  // Only the server decides that a place is worth recording.
  await refuseAt(gm, gm.state.version, { type: "moveToGrave", values: { targetId: 1, shown: true } });
  await refuseAt(gm, gm.state.version, { type: "moveToGrave", values: { targetId: 1, burial: { version: 1, automatic: true } } });
  await refuse(gm, { type: "roster", values: { expectedVersion: gm.state.version, command: { type: "park", memberIds: [1], shown: true } } });
  await member.waitForVersion(gm.state.version);
  expect(member.state).toEqual(gm.state);
  expect(await stored()).toEqual(gm.state);
});

test("A shared turn placed by hand in preparation stays there when someone joins it or a copy is added to it", async () => {
  const { gm, roster, stored, template } = await table({ start: false });
  // The scout, with Dexterity 10, is 0. By Dexterity the hounds would go first.
  const hound = await template("Hound", undefined, "creature", 16);
  await gm.send([addEntity(hound), addEntity(hound), addEntity(hound)]);
  await gm.send([0, 1, 2].map(instanceId => roster({ type: "initiative", instanceId, initiative: 14 })));
  await gm.send(roster({ type: "group", memberIds: [1, 2], name: "Hounds", rollerId: 1 }));
  const { id } = rosterState(gm.state).roster.groups[0];
  const order: SlotId[] = ["actor:0", `group:${id}`];
  await gm.send(roster({ type: "order", positions: [...order, "actor:3"] }));
  await gm.send(roster({ type: "join", memberIds: [3], groupId: id }));
  expect(places(await stored())).toEqual(order);
  await gm.send(roster({ type: "add", templateId: hound, quantity: 1, group: { kind: "existing", groupId: id } }));
  const board = await stored();
  expect([places(board), rosterState(board).roster.groups[0].memberIds]).toEqual([order, [1, 2, 3, 4]]);
});

test.each([
  ["a higher turn", 18],
  ["the front of the same tie", 14],
])("A shared turn placed by hand stays there when someone joins it from %s", async (_from, initiative) => {
  const { gm, roster, stored, template } = await table({ start: false });
  const hound = await template("Hound", undefined, "creature", 16);
  await gm.send([addEntity(hound), addEntity(hound), addEntity(hound)]);
  await gm.send([0, 1, 2].map(instanceId => roster({ type: "initiative", instanceId, initiative: 14 })));
  await gm.send(roster({ type: "group", memberIds: [1, 2], name: "Hounds", rollerId: 1 }));
  await gm.send(roster({ type: "initiative", instanceId: 3, initiative }));
  const { id } = rosterState(gm.state).roster.groups[0];
  const order: SlotId[] = ["actor:0", `group:${id}`];
  await gm.send(roster({ type: "order", positions: ["actor:3", ...order] }));
  expect(places(await stored())).toEqual(["actor:3", ...order]);
  await gm.send(roster({ type: "join", memberIds: [3], groupId: id }));
  const board = await stored();
  expect([places(board), rosterState(board).roster.groups[0].memberIds]).toEqual([order, [1, 2, 3]]);
});

/** A fight between the player's scout at 10 and a guard at 6. Four archers at 18, the third hidden, and two riders at 15
 * wait in reserve, each a shared turn. */
async function besieged() {
  const at = await table();
  const { gm, archer, roster, template, stored } = at;
  const rider = await template("Rider", undefined, "creature", 12);
  const add = (templateId: number, inReserve = true) => roster({ type: "add", templateId, inReserve });
  const score = (instanceId: number, initiative: number) => roster({ type: "initiative", instanceId, initiative });
  await gm.send([add(rider, false), ...Array.from({ length: 4 }, () => add(archer)), add(rider), add(rider),
    roster({ type: "group", memberIds: [2, 3, 4, 5], name: "East gate scouts", rollerId: 2 }), roster({ type: "group", memberIds: [6, 7], name: "Watch riders", rollerId: 6 }),
    roster({ type: "edit", instanceId: 4, hidden: true }), score(1, 6), score(2, 18), score(6, 15)]);
  const facts = new Map([[at.scout, { role: "creature" as const, dexterity: null }], [archer, { role: "creature" as const, dexterity: 10 }], [rider, { role: "creature" as const, dexterity: 12 }]]);
  const turns = async () => {
    const board = rosterState(await stored());
    return [currentSlot(board)?.id, ...board.roster.schedule.actNext, ...board.roster.schedule.remaining];
  };
  type Deploy = Extract<RosterRequest, { type: "deploy" }>;
  /** Sends a deployment and holds the server to what the GM was shown for it. */
  const deploy = async (memberIds: number[], extra: Partial<Deploy> = {}) => {
    const command: Deploy = { type: "deploy", memberIds, timing: "normal", ...extra };
    const shown = resolvePlacement(rosterState(gm.state), command, facts);
    if ("refusal" in shown) throw new Error(shown.refusal);
    await gm.send(roster(command));
    const saved = rosterState(await stored());
    expect([saved.roster.groups, saved.roster.schedule, places(saved)]).toEqual([shown.board.roster.groups, shown.board.roster.schedule, places(shown.board)]);
  };
  return { ...at, turns, deploy };
}

test("Scouts 1 and 3 of four arrive once behind the riders, one seen and one hidden, and the whole move is one entry to take back", async () => {
  const { gm, member, roster, refuse, stored, journal, correct, advance, turns, deploy } = await besieged();
  await deploy([6, 7], { timing: "actNext" });
  expect(await turns()).toEqual(["actor:0", "group:2", "actor:1"]);

  const command: RosterRequest = { type: "deploy", memberIds: [2, 4], timing: "actNext" };
  const stale = roster(command);
  await gm.send(roster({ type: "edit", instanceId: 3, privateLabel: "Bell rope" }));
  const before = await stored();
  const count = (await journal()).length;
  await refuse(gm, stale);
  await refuse(member, roster(command));
  // Nobody jumps the queue by regrouping it, and nobody returns to wait for a better place.
  await refuse(gm, roster({ type: "group", memberIds: [6, 1], name: "Rush", rollerId: 6 }));
  await refuse(gm, roster({ type: "join", memberIds: [2, 4], groupId: 2 }));
  await refuse(gm, roster({ type: "park", memberIds: [6, 7] }));
  await refuse(gm, roster({ ...command, before: "group:2" } as RosterRequest));
  expect(await stored()).toEqual(before);

  await deploy([2, 4], { timing: "actNext" });
  const deployed = await stored();
  const arrived = deployed.roster!.groups.find(group => group.memberIds.includes(2))!;
  expect(arrived).toMatchObject({ name: "East gate scouts B", memberIds: [2, 4], initiative: 18 });
  expect(await turns()).toEqual(["actor:0", "group:2", `group:${arrived.id}`, "actor:1"]);
  expect(await journal()).toHaveLength(count + 1);
  expect(reserveEntries(rosterState(deployed)).map(entry => [entry.group?.name, entry.members.map(row => row.instanceId), entry.scores])).toEqual([["East gate scouts", [3, 5], [18]]]);
  expect([3, 5].map(id => deployed.entityStates[id])).toEqual([3, 5].map(id => before.entityStates[id]));
  await member.waitForVersion(deployed.version);
  expect(member.state).toEqual(deployed);
  expect([2, 4].map(id => member.state.entityStates[id].hidden)).toEqual([false, true]);

  await correct(deployed.version);
  const undone = await stored();
  // Only the numbers already given out stay given out.
  expect({ ...undone.roster, nextGroupId: 0 }).toEqual({ ...before.roster, nextGroupId: 0 });
  expect(undone.entityStates).toEqual(before.entityStates);
  await correct(deployed.version);
  expect((await stored()).roster).toEqual(deployed.roster);

  await advance();
  await advance();
  expect((await turns())[0]).toBe(`group:${arrived.id}`);
  member.socket.disconnect();
  await member.reconnect();
  expect(member.state).toEqual(await stored());
  await advance();
  expect(await turns()).toEqual(["actor:1"]);
  await advance();
  const next = await stored();
  expect([next.currentRound, await turns()]).toEqual([2, [`group:${arrived.id}`, "group:2", "actor:0", "actor:1"]]);
});

test("An arrival during the last turn acts before the round ends, a roll falls once, and Undo returns it blank to reserve", async () => {
  const { gm, archer, roster, stored, correct, advance, turns, refuse, foreignPc, journal } = await besieged();
  await gm.send([roster({ type: "add", templateId: archer, inReserve: true }), roster({ type: "add", templateId: archer, inReserve: true })]);
  await gm.send(roster({ type: "group", memberIds: [8, 9], name: "Bridge hounds", rollerId: 8 }));
  const pc = await foreignPc();
  await pc.enroll();
  await gm.send(roster({ type: "add", templateId: pc.templateId, inReserve: true }));
  await advance();
  expect(await turns()).toEqual(["actor:1"]);
  const before = await stored();
  await refuse(gm, roster({ type: "deploy", memberIds: [8, 9], timing: "actNext" }));
  await refuse(gm, roster({ type: "deploy", memberIds: [10], timing: "normal", initiative: "roll" }));
  await refuse(gm, roster({ type: "deploy", memberIds: [10], timing: "actNext", initiative: 12 }));
  expect(await stored()).toEqual(before);

  const count = (await journal()).length;
  await gm.send(roster({ type: "deploy", memberIds: [8, 9], timing: "actNext", initiative: "roll", hidden: true }));
  const rolled = await stored();
  const [first, second] = [rolled.entityStates[8], rolled.entityStates[9]];
  expect(first).toMatchObject({ initiativeEntered: true, hidden: true, inReserve: false });
  expect(second.initiative).toBe(first.initiative);
  expect(first.initiative).toBeGreaterThan(0);
  expect(await turns()).toEqual(["actor:1", "group:3"]);
  expect(await journal()).toHaveLength(count + 1);
  await correct(rolled.version);
  expect((await stored()).entityStates).toEqual(before.entityStates);
  await correct(rolled.version);
  expect((await stored()).entityStates).toEqual(rolled.entityStates);
  await advance();
  expect([(await stored()).currentRound, (await turns())[0]]).toEqual([1, "group:3"]);
  await advance();
  expect((await stored()).currentRound).toBe(2);
});

test("Part of a waiting turn that ties one in play arrives where its preview put it, a typed zero and a blank included", async () => {
  const { gm, roster, stored, deploy, turns } = await besieged();
  await gm.send(roster({ type: "initiative", instanceId: 2, initiative: 6 }));
  await deploy([2, 3]);
  expect(places((await stored()))).toEqual(["actor:0", "actor:1", "group:3"]);
  await deploy([4], { initiative: 0, hidden: false });
  expect((await stored()).entityStates[4]).toMatchObject({ initiative: 0, initiativeEntered: true, hidden: false });
  await deploy([5], { initiative: null });
  await deploy([6, 7]);
  // 15 has passed at the scout’s 10. The last archer keeps the turn it was in, and blank it waits behind everyone, zero included.
  expect(await turns()).toEqual(["actor:0", "actor:1", "group:3", "actor:4", "group:1"]);
});

test("Preparation moves two of three scouts off the opening roster and back in, and they keep everything but the turn they shared", async () => {
  const { gm, archer, roster, stored, refuse } = await table({ start: false });
  await gm.send([addEntity(archer), addEntity(archer), addEntity(archer)]);
  await gm.send([roster({ type: "group", memberIds: [1, 2, 3], name: "West gate scouts", rollerId: 1 }), roster({ type: "initiative", instanceId: 1, initiative: 12 }),
    roster({ type: "edit", instanceId: 3, hidden: true, privateLabel: "Runner" })]);
  const before = await stored();
  await gm.send(roster({ type: "park", memberIds: [1, 3] }));
  const moved = await stored();
  expect(moved.entityStates).toEqual(before.entityStates.map(row => row.instanceId === 1 || row.instanceId === 3 ? { ...row, inReserve: true } : row));
  expect(moved.initiativeOrder).toEqual([2, 0]);
  expect(moved.roster!.groups).toEqual(expect.arrayContaining([
    expect.objectContaining({ name: "West gate scouts", memberIds: [2], rollerId: 2, initiative: 12 }), expect.objectContaining({ name: "West gate scouts B", memberIds: [1, 3], rollerId: 1, initiative: 12 })]));
  await gm.send(roster({ type: "deploy", memberIds: [1, 3], timing: "normal", initiative: 9 }));
  expect((await stored()).entityStates.map(row => [row.inReserve ?? false, row.initiative, row.hidden])).toEqual([[false, 10, false], [false, 9, false], [false, 12, false], [false, 9, true]]);
  await refuse(gm, roster({ type: "deploy", memberIds: [1], timing: "normal" }));
  await gm.send({ type: "startCombat", values: {} });
  const started = await stored();
  await refuse(gm, roster({ type: "park", memberIds: [1, 3] }));
  expect(await stored()).toEqual(started);
});

test("Scouts split up after their turn, with another turn inserted, and the turns still owed at their count are taken once", async () => {
  const { gm, member, archer, advance, roster, refuse, stored, correct } = await table({ start: false });
  // Elara 10, scouts A 8 (#1, #2), Hawk 8, Orin 6. A rider and a second hawk wait in reserve.
  await gm.send([1, 2, 3, 4].map(() => addEntity(archer)));
  await gm.send([roster({ type: "add", templateId: archer, inReserve: true }), roster({ type: "add", templateId: archer, inReserve: true })]);
  await gm.send([[1, 8], [2, 8], [3, 8], [4, 6], [5, 15], [6, 8]].map(([instanceId, initiative]) => roster({ type: "initiative", instanceId, initiative })));
  await gm.send(roster({ type: "group", memberIds: [1, 2], name: "Scouts A", rollerId: 1 }));
  await gm.send({ type: "startCombat", values: {} });
  await gm.send({ type: "moveToGrave", values: { targetId: 3 } });
  await advance();
  await gm.send(roster({ type: "deploy", memberIds: [5], timing: "actNext" }));
  await advance();
  const before = await stored();
  const split: RosterRequest = { type: "split", memberIds: [1, 2] };
  await refuse(gm, roster({ ...split, reachedBy: { members: [3] } } as RosterRequest));
  expect(await stored()).toEqual(before);

  await gm.send(roster(split));
  const apart = await stored();
  expect(apart.roster!.schedule.reachedBy).toEqual({ members: [1, 2] });
  await correct(apart.version);
  expect((await stored()).roster!.schedule).toEqual(before.roster!.schedule);
  await correct(apart.version);
  expect((await stored()).roster!.schedule).toEqual(apart.roster!.schedule);

  await gm.send({ type: "restoreFromGrave", values: { targetId: 3, hp: 5 } });
  await gm.send(roster({ type: "deploy", memberIds: [6], timing: "normal" }));
  const taken: number[] = [];
  while ((await stored()).currentRound === 1) {
    await advance();
    taken.push(...currentSlot(rosterState(await stored()))!.memberIds);
  }
  expect(taken).toEqual([3, 6, 4, 5]);
  await member.waitForVersion(gm.state.version);
  expect(member.state).toEqual(gm.state);
});
