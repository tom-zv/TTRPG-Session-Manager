import { reviewed } from "../../fixtures/lifecycle.js";
import { expect, test } from "vitest";
import type { EncounterHistory, RewindPreview } from "shared/DTO/encounterHistory.js";
import type { EncounterCombatStats } from "shared/DTO/combatStats.js";
import type { RosterRequest } from "shared/domain/encounters/dnd5e/combat/rosterRequest.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import snapshots from "src/api/encounters/dnd5e/dnd5eEncounterSnapshotsModel.js";
import encounterService from "src/api/encounters/encounterService.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { clockForecast, forecastChange, positionForecast } from "shared/domain/encounters/dnd5e/combat/turnForecast.js";
import { pendingForTurn } from "shared/domain/encounters/dnd5e/combat/triggers.js";
import { addEntity, damage, encounterRequest, turnRequest } from "../../fixtures/encounters.js";
import { twoTurnTable } from "../../fixtures/twoTurnTable.js";
import { createCampaign, createGm, createPlayer } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";
import { asOlderServer } from "../../support/olderWithdrawals.js";
import { scriptedEncounterClient } from "../../support/scriptedEncounterClient.js";
import { closeSocketServers, emitWithAck, startSocketServer } from "../../support/socket.js";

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
  const submit = (client: typeof gm, event: DnD5eEncounterEvent | DnD5eEncounterEvent[], baseVersion = 3) =>
    emitWithAck(client.socket, "encounter:request", encounterRequest([event].flat(), { encounterId, baseVersion }));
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
  await expect(submit(gm, [hide, stale])).resolves.toMatchObject({ success: false });
  await gm.send(hide);
  await expect(submit(member, await grant())).resolves.toMatchObject({ success: false });
  await gm.send(roster({ type: "edit", instanceId: 1, hidden: false }));
  const beforePark = await grant();
  await asOlderServer(() => gm.send(roster({ type: "park", memberIds: [1] })));
  await expect(submit(gm, beforePark)).resolves.toMatchObject({ success: false });
  const parked = await stored();
  await member.send(turnRequest(parked, run, [{ controllerUserIds: [player.user.id], controllerRevision: 1 }]));
  await gm.send(await reviewed(gm.state.id, "resetEncounter"));
  await gm.send({ type: "startCombat", values: {} });
  const restarted = await stored();
  const current = (await history()).runId;
  expect(current).not.toEqual(run);
  for (const previous of [run, null]) {
    await expect(submit(gm, turnRequest(restarted, previous, [{ controllerUserIds: [player.user.id], controllerRevision: 1 }]), restarted.version)).resolves.toMatchObject({ success: false });
  }
  expect(await stored()).toEqual(restarted);
  await gm.send(turnRequest(restarted, current, [{ controllerUserIds: [player.user.id], controllerRevision: 1 }]));
  expect((await stored()).currentRound).toBe(2);
});

test.each(["moveToGrave", "park"] as const)("Another player's member leaves the shared turn with whoever runs the rest after %s, also for Undo of an older turn", async how => {
  const { gm, member, player, other, changeControl, submit, grant, roster, run, stored, history } = await sharedTurn();
  await changeControl([other.user.id]);
  await expect(submit(member, await grant())).resolves.toMatchObject({ success: false });
  await asOlderServer(() => gm.send(how === "park" ? roster({ type: "park", memberIds: [1] }) : { type: "moveToGrave", values: { targetId: 1 } }));
  await member.waitForVersion(gm.state.version);
  const before = await stored();
  // Only the member in play answers for the turn.
  await member.send(turnRequest(before, run, [{ controllerUserIds: [player.user.id], controllerRevision: 1 }]));
  await gm.waitForVersion(member.state.version);
  const offer = (await history(player)).entries[0].correction;
  if (!offer?.ok) throw new Error("Expected the player's own Undo");
  await member.send({ type: "history", values: offer.preview });
  expect(await stored()).toMatchObject({ currentRound: before.currentRound, currentTurn: before.currentTurn });
});

test("An insertion invalidates a delayed advance even when both controllers and the acting slot survive", async () => {
  const { gm, member, grant, roster, stored, history, run, player } = await sharedTurn();
  await gm.send(roster({ type: "add", templateId: gm.state.entityStates[0].templateId, inReserve: true }));
  const delayed = encounterRequest([await grant()], { encounterId: gm.state.id, baseVersion: gm.state.version });
  const submit = () => emitWithAck(member.socket, "encounter:request", delayed);
  await gm.send(roster({ type: "deploy", memberIds: [2], hidden: false, timing: "actNext", initiative: 9 }));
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
  // From here on it takes its ordinary place: a score comes before the blank shared turn.
  expect([wrapped.currentRound, wrapped.initiativeOrder[wrapped.currentTurn]]).toEqual([2, 2]);
});

test("Two clients ending the first of back-to-back turns of one actor leave the second still to be taken", async () => {
  const { gm, member, advance, request, submit, acting, stored, occurrence } = await twoTurnTable([22, 8], 22);
  expect(acting()).toEqual([1, "actor:0"]);
  const first = advance();
  const began = occurrence();
  const results = await Promise.all([submit(gm, request(first)), submit(member, request(first))]);
  expect(results).toEqual(expect.arrayContaining([{ success: true }, expect.objectContaining({ success: false })]));
  await Promise.all([gm.waitForVersion(4), member.waitForVersion(4)]);
  expect(acting(member.state)).toEqual([1, "extra:0"]);
  expect(occurrence()).toBeGreaterThan(began);
  expect(await stored()).toEqual(gm.state);
  const wrongPosition = advance();
  wrongPosition.values.token.slotId = "actor:0";
  await expect(submit(gm, request(wrongPosition))).resolves.toMatchObject({ success: false });
  await member.send(advance());
  await gm.waitForVersion(5);
  expect(acting()).toEqual([1, "actor:1"]);
});

test.each(["success", "failure"] as const)("Venom and Frost Mark run through both turns of one naga when the extra save is a %s", async outcome => {
  const { gm, member, host, connect, advance, request, submit, acting, stored, occurrence, journal } = await twoTurnTable([22, 17, 8], 12);
  const reaction = () => gm.state.entityStates[0].reactionUsed;
  const effect = (name: string) => gm.state.effects!.applications.find(app => app.snapshot.name === name);
  const venom = () => effect("Venom")?.recipients[0].clock?.remaining;
  // 22: spend the reaction, then fail Venom. Two rounds are left.
  await gm.send({ type: "effect", values: { type: "apply", source: 2, targets: [{ instanceId: 0 }], preset: {
    name: "Venom", conditions: [{ name: "poisoned" }], duration: { kind: "rounds", count: 2, anchor: "target", boundary: "end" },
    saves: [{ ability: "con", dc: { kind: "fixed", value: 15 }, anchor: "target", boundary: "end",
      onSuccess: "endRecipient", onFailure: "continue" }] } } });
  await gm.send({ type: "setReactionUsed", values: { targetId: 0, used: true } });
  const asked = pendingForTurn(rosterState(gm.state));
  expect(asked).toMatchObject([{ turn: { occurrence: occurrence(), slotId: "actor:0", round: 1 } }]);
  await gm.send(advance(gm.state, "failure"));
  expect([acting(), venom(), reaction()]).toEqual([[1, "actor:1"], 2, true]);

  // 17: Frost Mark until the end of the naga's next turn.
  await gm.send({ type: "effect", values: { type: "apply", source: 1, targets: [{ instanceId: 0 }],
    preset: { name: "Frost Mark", duration: { kind: "nextTurn", anchor: "target", boundary: "end" } } } });
  await gm.send(advance());
  // 12: the reaction is back and the same save is asked afresh.
  expect([acting(), venom(), reaction(), !!effect("Frost Mark")]).toEqual([[1, "extra:0"], 2, false, true]);
  const again = pendingForTurn(rosterState(gm.state));
  expect(again).toMatchObject([{ turn: { occurrence: occurrence(), slotId: "extra:0", round: 1 } }]);
  expect(again[0].turn!.occurrence).not.toBe(asked[0].turn!.occurrence);

  // The reply is lost with the connection. The same request later answers without another turn.
  await member.waitForVersion(gm.state.version);
  const version = gm.state.version + 1;
  const sent = request(advance(gm.state, outcome));
  gm.socket.emit("encounter:request", sent, () => undefined);
  await member.waitForVersion(version);
  gm.socket.disconnect();
  await gm.reconnect();
  expect(await submit(gm, sent)).toEqual({ success: true });
  expect(gm.state.version).toBe(version);
  expect((await stored()).version).toBe(version);
  // 8: Frost Mark is gone. Venom is gone or still has two rounds.
  expect([acting(), !!effect("Frost Mark"), venom()]).toEqual([[1, "actor:2"], false, outcome === "success" ? undefined : 2]);

  const ended = (await journal()).filter(action => action.appliedEvents[0].type === "nextTurn");
  expect(ended.map(action => action.occurrence!.slotId)).toEqual(["actor:0", "actor:1", "extra:0"]);
  expect(new Set(ended.map(action => action.occurrence!.id)).size).toBe(3);

  // A restarted server continues from storage. Only the main turn of round 2 spends a round.
  await closeSocketServers();
  const fresh = await (await connect())(host);
  expect(fresh.state).toEqual(member.state);
  const remaining = () => fresh.state.effects!.applications[0]?.recipients[0].clock?.remaining;
  await fresh.send(advance(fresh.state));
  expect([acting(fresh.state), remaining()]).toEqual([[2, "actor:0"], outcome === "success" ? undefined : 2]);
  await fresh.send(advance(fresh.state, "failure"));
  expect(remaining()).toBe(outcome === "success" ? undefined : 1);
  await fresh.send(advance(fresh.state));
  await fresh.send(advance(fresh.state, "failure"));
  expect([acting(fresh.state), remaining()]).toEqual([[2, "actor:2"], outcome === "success" ? undefined : 1]);
});

test("A delayed advance is refused when a score edit put someone else next, but not when the next turn is the same", async () => {
  const { gm, member, advance, request, submit, acting } = await twoTurnTable([22, 17, 8], 12);
  const delayed = request(advance());
  await gm.send({ type: "setInitiative", values: { targetId: 2, initiative: 9 } });
  expect(await submit(member, delayed)).toEqual({ success: true });
  await gm.waitForVersion(5);
  expect(acting()).toEqual([1, "actor:1"]);
  const moved = request(advance());
  await gm.send({ type: "setInitiative", values: { targetId: 2, initiative: 14 } });
  expect(await submit(member, moved)).toMatchObject({ success: false });
  expect(acting()).toEqual([1, "actor:1"]);
  await gm.send(advance());
  expect(acting()).toEqual([1, "actor:2"]);
});

test("A delayed advance into the next round is refused when the same naga's other turn now opens it", async () => {
  const { gm, member, advance, request, submit, acting } = await twoTurnTable([17, 8], 22);
  expect(acting()).toEqual([1, "extra:0"]);
  await gm.send(advance());
  await gm.send(advance());
  const delayed = request(advance());
  await gm.send({ type: "setInitiative", values: { targetId: 0, initiative: 25 } });
  expect(await submit(member, delayed)).toMatchObject({ success: false });
  await gm.send(advance());
  expect(acting()).toEqual([2, "actor:0"]);
});

test("A delayed advance compares who is really next: an unchanged extra turn passes, a buried successor does not", async () => {
  const opening = await twoTurnTable([17, 15, 8], 22);
  while (opening.acting()[1] !== "actor:2") await opening.gm.send(opening.advance());
  const wrap = opening.request(opening.advance());
  await opening.gm.send({ type: "setInitiative", values: { targetId: 1, initiative: 19 } });
  let version = opening.gm.state.version + 1;
  expect(await opening.submit(opening.member, wrap)).toEqual({ success: true });
  await opening.gm.waitForVersion(version);
  expect(opening.acting()).toEqual([2, "extra:0"]);

  const { gm, member, advance, request, submit, acting, correct } = await twoTurnTable([22, 17, 8], 12);
  // A hit that was undone again and the burial of someone later leave the same turn next.
  const allowed = request(advance());
  await gm.send(damage(1, 3));
  await correct(gm.state.version);
  await gm.send({ type: "moveToGrave", values: { targetId: 2 } });
  version = gm.state.version + 1;
  expect(await submit(member, allowed)).toEqual({ success: true });
  await gm.waitForVersion(version);
  expect(acting()).toEqual([1, "actor:1"]);

  await gm.send(advance());
  await gm.send(advance());
  expect(acting()).toEqual([2, "actor:0"]);
  const redirected = request(advance());
  await gm.send({ type: "moveToGrave", values: { targetId: 1 } });
  version = gm.state.version;
  expect(await submit(member, redirected)).toMatchObject({ success: false });
  expect([gm.state.version, acting()]).toEqual([version, [2, "actor:0"]]);
  await gm.send(advance());
  expect(acting()).toEqual([2, "extra:0"]);
});

test("A delayed advance sees through arrivals, effects and corrections to who is really next, and must name its version", async () => {
  const { gm, member, advance, request, submit, acting, correct } = await twoTurnTable([22, 17, 8], 12);
  const unversioned = { ...request(advance()), baseVersion: undefined };
  for (const client of [gm, member]) {
    expect(await submit(client, unversioned)).toMatchObject({ success: false, error: expect.stringMatching(/Turn changed/) });
  }
  const delayed = request(advance());
  await gm.send(addEntity(gm.state.entityStates[0].templateId));
  await gm.send({ type: "effect", values: { type: "apply", source: 0, targets: [{ instanceId: 3 }],
    preset: { name: "Grapple", conditions: [{ name: "grappled" }] } } });
  await correct(gm.state.version);
  await gm.send({ type: "effect", values: { type: "apply", source: 0, targets: [{ instanceId: 2 }],
    preset: { name: "Hold", conditions: [{ name: "grappled" }] } } });
  const version = gm.state.version + 1;
  expect(await submit(member, delayed)).toEqual({ success: true });
  await gm.waitForVersion(version);
  expect(acting()).toEqual([1, "actor:1"]);

  // From 17 the board showed 12 next. The same edits do not hide that 8 moved ahead of it.
  const moved = request(advance());
  await gm.send(addEntity(gm.state.entityStates[0].templateId));
  await gm.send({ type: "setInitiative", values: { targetId: 2, initiative: 14 } });
  await gm.send({ type: "moveToGrave", values: { targetId: 3 } });
  expect(await submit(member, moved)).toMatchObject({ success: false, error: expect.stringMatching(/next turn changed/) });
  expect(acting()).toEqual([1, "actor:1"]);
});

test("Bringing the last combatant back starts the turn it is still owed, once and for good", async () => {
  const { gm, host, connect, submit, request, acting, stored } = await twoTurnTable([22], 12);
  await gm.send({ type: "effect", values: { type: "apply", source: 0, targets: [{ instanceId: 0 }], preset: {
    name: "Brief", duration: { kind: "nextTurn", anchor: "target", boundary: "start" } } } });
  await gm.send({ type: "effect", values: { type: "apply", source: 0, targets: [{ instanceId: 0 }], preset: {
    name: "Ordeal", saves: [{ ability: "con", dc: { kind: "fixed", value: 15 }, anchor: "target", boundary: "start",
      onSuccess: "endRecipient", onFailure: "continue" }] } } });
  await gm.send({ type: "moveToGrave", values: { targetId: 0 } });
  expect(acting()).toEqual([1, undefined]);
  await closeSocketServers();
  const fresh = await (await connect())(host);
  const back = request({ type: "restoreFromGrave", values: { targetId: 0, hp: 5 } }, fresh.state.version);
  const version = fresh.state.version + 1;
  expect(await submit(fresh, back)).toEqual({ success: true });
  await fresh.waitForVersion(version);
  const board = (state = fresh.state) => [acting(state), state.effects!.applications.map(app => app.snapshot.name),
    state.effects!.pending.map(row => row.turn?.slotId)];
  const returned = [[1, "extra:0"], ["Ordeal"], ["extra:0"]];
  expect(board()).toEqual(returned);
  expect(await stored()).toEqual(fresh.state);
  // The retry answers without another turn.
  expect(await submit(fresh, back)).toEqual({ success: true });
  expect((await stored()).version).toBe(version);
});

test("A live correction keeps the acting turn and the waiting ones, and what the preview names is what then happens", async () => {
  const { gm, member, advance, request, submit, acting, stored, occurrence } = await twoTurnTable([22, 14, 8], 12);
  const roster = (command: RosterRequest, expectedVersion = gm.state.version): DnD5eEncounterEvent =>
    ({ type: "roster", values: { expectedVersion, command } });
  await gm.send(advance());
  expect(acting()).toEqual([1, "actor:1"]);
  await gm.send({ type: "setReactionUsed", values: { targetId: 1, used: true } });
  await gm.send({ type: "effect", values: { type: "apply", source: 1, targets: [{ instanceId: 2 }],
    preset: { name: "Frost Mark", duration: { kind: "nextTurn", anchor: { instanceId: 0 }, boundary: "end" } } } });
  const began = occurrence();
  const openedAt = gm.state.version;
  // At 14 a waiting 8 goes to 19, the spent 22 to 7 and the acting 14 to 3.
  for (const [instanceId, initiative] of [[2, 19], [0, 7], [1, 3]]) await gm.send(roster({ type: "initiative", instanceId, initiative }));
  expect([acting(), occurrence(), gm.state.entityStates[1].reactionUsed, gm.state.effects!.applications.length]).toEqual([[1, "actor:1"], began, true, 1]);
  expect(await submit(member, request(roster({ type: "initiative", instanceId: 2, initiative: 1 })))).toMatchObject({ success: false });
  expect(await submit(gm, request(roster({ type: "initiative", instanceId: 2, initiative: 1 }, openedAt)))).toMatchObject({ success: false });

  // Frost Mark waits for the naga's next turn, which removing the one at 12 puts off to the next round.
  const board = rosterState(gm.state);
  const removed = forecastChange(board, { type: "removeTurn", instanceId: 0 }, new Map())!;
  expect(clockForecast(board, removed, 0)).toMatchObject([{ name: "Frost Mark",
    before: { slot: { id: "extra:0" }, round: 1 }, after: { slot: { id: "actor:0" }, round: 2 } }]);
  const marked = () => gm.state.effects!.applications.length;
  await gm.send(advance());
  expect(acting()).toEqual([1, "actor:2"]);
  await gm.send(advance());
  expect([acting(), marked()]).toEqual([[1, "extra:0"], 1]);
  expect(await submit(gm, request(roster({ type: "removeTurn", instanceId: 0 })))).toMatchObject({ success: false, error: expect.stringMatching(/Finish/) });
  await gm.send(advance());
  // The spent 22 that became 7 does not act again, so the round turns over.
  expect([acting(), marked()]).toEqual([[2, "actor:2"], 0]);
  await member.waitForVersion(gm.state.version);
  expect(member.state).toEqual(gm.state);
  expect(await stored()).toEqual(gm.state);
});

test("A second turn taken this round, removed and added again waits for the next one", async () => {
  const { gm, member, advance, acting, stored } = await twoTurnTable([17, 8], 22);
  const roster = (command: RosterRequest): DnD5eEncounterEvent => ({ type: "roster", values: { expectedVersion: gm.state.version, command } });
  expect(acting()).toEqual([1, "extra:0"]);
  await gm.send(advance());
  await gm.send(roster({ type: "removeTurn", instanceId: 0 }));
  await gm.send(roster({ type: "addTurn", instanceId: 0, initiative: 2 }));
  expect(positionForecast(rosterState(gm.state), "extra:0")!.thisRound).toEqual({ status: "spent" });
  const order = [acting()];
  while (order.length < 5) {
    await gm.send(advance());
    order.push(acting());
  }
  expect(order).toEqual([[1, "actor:0"], [1, "actor:1"], [2, "actor:0"], [2, "actor:1"], [2, "extra:0"]]);
  await member.waitForVersion(gm.state.version);
  expect(member.state).toEqual(gm.state);
  expect(await stored()).toEqual(gm.state);
});
