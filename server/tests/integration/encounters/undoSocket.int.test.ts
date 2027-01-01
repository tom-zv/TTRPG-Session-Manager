import { reactionMark, reactionSpent } from "shared/domain/encounters/dnd5e/testSupport.js";
import { afterEach, expect, test, vi } from "vitest";
import type { EncounterCombatStats } from "shared/DTO/combatStats.js";
import type { EncounterHistory, HistoryPreview, RewindPreview } from "shared/DTO/encounterHistory.js";
import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import { forecastReminders } from "shared/domain/encounters/dnd5e/combat/encounterSchedule.js";
import { pendingForTurn } from "shared/domain/encounters/dnd5e/combat/triggers.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import type { EncounterOperation } from "shared/sockets/encounters/types.js";
import { PcSheetSocketEvents } from "shared/sockets/encounters/socketEvents.js";
import campaignService from "src/api/campaigns/campaignService.js";
import snapshots from "src/api/encounters/dnd5e/dnd5eEncounterSnapshotsModel.js";
import encounterService from "src/api/encounters/encounterService.js";
import actionModel from "src/api/encounters/history/actionModel.js";
import { dnd5ePool } from "src/db.js";
import { turnRequest, addEntity, damage, encounterRequest, removeEntity } from "../../fixtures/encounters.js";
import { reversible, twoTurnTable } from "../../fixtures/twoTurnTable.js";
import { createCampaign, createGm, createPlayer } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";
import { scriptedEncounterClient } from "../../support/scriptedEncounterClient.js";
import { closeSocketServers, emitWithAck, startSocketServer, waitForEvent } from "../../support/socket.js";

afterEach(() => vi.restoreAllMocks());

type Client = Awaited<ReturnType<typeof scriptedEncounterClient>>;
const confirm = (values: HistoryPreview): DnD5eEncounterEvent => ({ type: "history", values });
const request = (client: Client, ...events: DnD5eEncounterEvent[]) =>
  encounterRequest(events, { encounterId: client.state.id, baseVersion: client.state.version });
const submit = (client: Client, payload: unknown) => emitWithAck(client.socket, "encounter:request", payload);
const refused = { success: false };

async function runningTable() {
  const http = createHttpAgent();
  const host = await createGm();
  const member = await createPlayer();
  const campaign = await createCampaign(host.user, { members: [member.user] });
  const id = await encounterService.insertEncounter("dnd5e", {
    system_id: await encounterService.getSystemId("dnd5e"), campaign_id: campaign.id, name: "Bridge", gm_notes: [],
  }, host.user);
  async function combatant(name: string, role: "pc" | "creature") {
    const response = await asToken(http.post("/api/dnd5e/entities"), host.token)
      .send({ data: { name, role, hp: 10 }, placement: { campaignIds: null, hidden: false } }).expect(201);
    return (response.body as { entity: DnD5eEntityDetails }).entity.templateId;
  }
  const pc = await combatant("Aria", "pc");
  await campaignService.addPartyMember(campaign.id, pc);
  const guard = await combatant("Guard", "creature");
  const control = (userIds: number[]) => asToken(http.put(`/api/dnd5e/entities/${pc}/controllers`), host.token)
    .send({ userIds }).expect(200);
  await control([member.user.id]);

  async function connect() {
    const server = await startSocketServer();
    return async (account: typeof host) =>
      scriptedEncounterClient(await server.connect("/encounter", account.token), id, account.user.username);
  }
  const join = await connect();
  const gm = await join(host);
  await gm.send([addEntity(pc), addEntity(guard),
    { type: "updateEncounterSettings", values: { patch: { automation: { zeroHpTransfer: "auto" } } } },
    { type: "setTempHp", values: { targetId: 1, tempHp: 2 } }, { type: "startCombat", values: {} }]);
  const player = await join(member);
  const path = `/api/dnd5e/encounters/${id}`;
  const stored = () => snapshots.getSnapshot(id);
  const journal = async () => actionModel.listAfter((await actionModel.currentRun(id, dnd5ePool))!, 0, dnd5ePool);
  const stats = async () => (await asToken(http.get(path + "/stats"), host.token).expect(200)).body as EncounterCombatStats;
  const history = async (account = host) =>
    (await asToken(http.get(path + "/history"), account.token).expect(200)).body as EncounterHistory;
  async function correction(account = host, version = 2) {
    const entry = (await history(account)).entries.find(row => row.version === version);
    if (!entry?.correction?.ok) throw new Error(`No correction for version ${version}`);
    return entry.correction.preview;
  }
  async function converged(version: number) {
    await Promise.all([gm.waitForVersion(version), player.waitForVersion(version)]);
    expect(gm.state).toEqual(player.state);
    expect(await stored()).toEqual(gm.state);
  }
  return { http, host, member, campaign, pc, gm, player, path, connect, combatant, control,
    stored, journal, stats, history, correction, converged };
}

test.each(["undo", "rewind"])("a retry counts once across %s and redo", async kind => {
  const { gm, player, converged, correction, stored, http, path, host, member } = await runningTable();
  const hit = request(player, damage(1, 5));
  const retry = () => submit(player, { ...hit, baseVersion: player.state.version });
  expect(await retry()).toEqual({ success: true });
  await converged(2);
  const undo = await correction();
  await gm.send(confirm(undo));
  await converged(3);
  await gm.send(confirm(await correction()));
  await converged(4);
  expect(await retry()).toEqual({ success: true });
  expect((await stored())?.version).toBe(4);
  expect(gm.state.entityStates[1].currentHp).toBe(7);

  let answers;
  if (kind === "rewind") {
    const response = await asToken(http.get(`${path}/history/${undo.anchorOperationId}/rewind-preview`), host.token).expect(200);
    const result = response.body as RewindPreview;
    if (!result.ok) throw new Error(result.reason);
    const rewound = await submit(gm, request(gm, confirm(result.preview)));
    await converged(5);
    answers = [rewound, await retry()];
  } else {
    // Send in order on one socket without waiting for Undo to commit. Both name version 4.
    const correctionRequest = request(player, confirm(await correction(member)));
    answers = await Promise.all([submit(player, correctionRequest), retry()]);
  }
  expect(answers).toEqual([{ success: true }, { success: true }]);
  expect((await stored())?.version).toBe(6);
  await converged(6);
  expect(player.state.entityStates[1].currentHp).toBe(7);
  expect(await retry()).toEqual({ success: true });
  expect((await stored())?.version).toBe(6);
});

test("A lethal hit reverses once on both boards, survives a retry and redoes the same kill after restart", async () => {
  const { gm, player, member, converged, stats, journal, correction, stored, connect } = await runningTable();
  await player.send(damage(1, 14));
  await converged(2);
  const dead = player.state;
  expect(dead.entityStates[1]).toMatchObject({ currentHp: 0, tempHp: 0, inGrave: true });
  const hit = await stats();
  expect(hit.events).toMatchObject([{ tempHpAbsorbed: 2, effectiveAmount: 10, overkillAmount: 2, causedKill: true }]);
  const preview = await correction(member);
  const undo = request(player, confirm(preview));
  const before = await journal();
  const append = actionModel.append;
  vi.spyOn(actionModel, "append").mockImplementationOnce(async (...args) => {
    await append(...args);
    throw new Error("Failed after writing reversal links");
  });
  const broadcasts: EncounterOperation[] = [];
  gm.socket.on("encounter:operation", op => broadcasts.push(op));
  expect(await submit(player, undo)).toMatchObject({ success: false, error: "Failed after writing reversal links" });
  expect(await stored()).toEqual(dead);
  expect(await journal()).toEqual(before);
  expect(await stats()).toEqual(hit);

  expect(await submit(player, undo)).toEqual({ success: true });
  await converged(3);
  expect(broadcasts).toMatchObject([{ version: 3, appliedEvents: [{ type: "restoreCombat" }] }]);
  expect(JSON.stringify(broadcasts)).not.toContain(preview.anchorOperationId);
  expect(player.state.entityStates[1]).toMatchObject({ currentHp: 10, tempHp: 2, inGrave: false });
  expect(player.state.initiativeOrder).toEqual([0, 1]);
  expect((await stats()).events).toEqual([]);
  const rows = await journal();
  expect(rows[1]).toMatchObject({ isEffective: false, lastReversalId: broadcasts[0].operationId });
  expect(rows[2]).toMatchObject({ actorUserId: member.user.id, reversal: { kind: "undo", targets: preview.targets } });
  player.socket.disconnect();
  await player.reconnect();
  expect(player.state).toEqual(gm.state);
  expect(await submit(player, undo)).toEqual({ success: true });
  expect(await submit(player, request(player, confirm(preview)))).toMatchObject(refused);
  expect(player.applied).toEqual([2, 3]);
  expect(gm.applied).toEqual([1, 2, 3]);

  await closeSocketServers();
  const fresh = await (await connect())(member);
  expect(fresh.state).toEqual(gm.state);
  expect(await submit(fresh, undo)).toMatchObject(refused);
  const redo = await correction(member);
  expect(redo.kind).toBe("redo");
  await fresh.send(confirm(redo));
  await fresh.waitForVersion(4);
  expect(fresh.state.entityStates).toEqual(dead.entityStates);
  expect(fresh.state.initiativeOrder).toEqual(dead.initiativeOrder);
  expect(await stored()).toEqual(fresh.state);
  expect((await journal()).map(row => row.version)).toEqual([1, 2, 3, 4]);
  expect(await stats()).toEqual(hit);
});

test("Only a complete GM rewind applies, with no client patches or accompanying commands", async () => {
  const { gm, member, player, path, http, host, pc, campaign, correction, stored, journal, converged } = await runningTable();
  await gm.send(damage(0, 3));
  const first = await correction();
  expect(await submit(player, request(player, confirm(first)))).toMatchObject(refused);
  await gm.send(turnRequest(gm.state, first.runId, [{ controllerUserIds: [member.user.id], controllerRevision: 1 }]));
  await converged(3);
  const response = await asToken(http.get(`${path}/history/${first.anchorOperationId}/rewind-preview`), host.token).expect(200);
  const result = response.body as RewindPreview;
  if (!result.ok) throw new Error(result.reason);
  const { preview } = result;
  expect(preview.targets).toHaveLength(2);
  const original = await journal();
  expect(await submit(player, request(player, confirm(preview)))).toMatchObject(refused);
  const forged = { type: "restoreCombat", values: { direction: "before", advanceTurn: true, steps: [] } } as const;
  for (const requestedEvents of [
    [forged], [{ type: "history", values: { ...preview, restore: forged.values } }],
    [damage(0, 1), confirm(preview)], [confirm(preview), confirm(preview)],
    [confirm({ ...preview, targets: preview.targets.slice(0, 1) })],
    [confirm({ ...preview, targets: [...preview.targets].reverse() })],
  ]) {
    expect(await submit(gm, { ...request(gm), requestedEvents })).toMatchObject(refused);
  }
  expect(await stored()).toEqual(gm.state);
  expect(await journal()).toEqual(original);
  expect(await emitWithAck(player.socket, PcSheetSocketEvents.WATCH, {
    watchId: "aria", campaignId: campaign.id, entityId: pc,
  })).toEqual({ success: true });
  const changed = waitForEvent(player.socket, PcSheetSocketEvents.CHANGED);
  await gm.send(confirm(preview));
  expect(await changed).toEqual([{ reason: "live-vitals" }]);
  await converged(4);
  expect(gm.state.currentTurn).toBe(0);
  expect(gm.state.entityStates[0].currentHp).toBe(10);
  const redo = await correction();
  expect(await submit(gm, request(gm, confirm({ ...redo, targets: preview.targets })))).toMatchObject(refused);
  await gm.send(confirm(redo));
  await converged(5);
  expect(gm.state.currentTurn).toBe(1);
  expect(gm.state.entityStates[0].currentHp).toBe(7);
});

test("Lost control and a hidden blocker refuse a player's real preview without disclosing the blocker", async () => {
  const { gm, player, member, control, combatant, correction, history, converged, journal } = await runningTable();
  await player.send(damage(1, 4));
  const preview = await correction(member);
  await control([]);
  expect(await submit(player, request(player, confirm(preview)))).toMatchObject(refused);
  await control([member.user.id]);
  await gm.send([addEntity(await combatant("Mimic", "creature")), { type: "setHidden", values: { targetId: 2, hidden: true } }]);
  await gm.send({ type: "damage", values: { targetId: 1, amount: 2, source: { kind: "combatant", instanceId: 2 } } });
  await converged(4);
  const secret = (await history()).entries[0];
  const page = await history(member);
  expect(page.entries[0].correction).toEqual({ ok: false, reason: "unavailable" });
  const error = waitForEvent(player.socket, "error");
  const ack = await submit(player, request(player, confirm({ ...preview, version: page.version })));
  expect(ack).toMatchObject(refused);
  const received = JSON.stringify([page, ack, await error]);
  expect(received).not.toContain(secret.operationId);
  expect(received).not.toContain("Mimic");
  expect(await journal()).toHaveLength(4);
});

test("A queued heal wins over a stale undo and a released PC keeps their independent sheet edit", async () => {
  const { gm, player, host, http, pc, campaign, converged, correction, stored } = await runningTable();
  await gm.send(damage(0, 5));
  const preview = await correction();
  // Send both without waiting for an acknowledgement. Socket order puts the heal first.
  const [, ack] = await Promise.all([
    gm.send({ type: "heal", values: { targetId: 0, amount: 2 } }),
    submit(gm, request(gm, confirm(preview))),
  ]);
  expect(ack).toMatchObject(refused);
  await converged(3);
  expect(player.state.entityStates[0].currentHp).toBe(7);
  const undoHeal = await correction(host, 3);
  await gm.send(removeEntity(0));
  const sheet = `/api/dnd5e/entities/${pc}/pc-sheet`;
  const query = `?campaignId=${campaign.id}`;
  const read = async () => (await asToken(http.get(sheet + query), host.token).expect(200)).body as PcSheet;
  const released = await read();
  expect(released.vitals.currentHp).toBe(7);
  await asToken(http.post(sheet + "/commands" + query), host.token)
    .send({ kind: "setHp", hp: 4, expected: released.revisions }).expect(200);
  await gm.send(addEntity(pc));
  await converged(5);
  expect(await submit(gm, request(gm, confirm({ ...undoHeal, version: 5 })))).toMatchObject(refused);
  expect((await stored())?.entityStates.at(-1)).toMatchObject({ instanceId: 2, currentHp: 4 });
  expect((await read()).vitals.currentHp).toBe(4);
});

test("player correction restores the original concentration check without granting a former controller another save", async () => {
  const { gm, member, player, control, converged, stored, correction, journal } = await runningTable();
  await gm.send({ type: "effect", values: { type: "apply", source: 0, targets: [{ instanceId: 1 }],
    preset: { name: "Ward", concentration: true } } });
  await converged(2);
  await player.send(damage(0, 2));
  await converged(3);
  const original = player.state.effects!.pending[0];
  await player.send(confirm(await correction(member, 3)));
  await converged(4);
  expect(player.state.effects!.pending).toEqual([]);
  await player.send(confirm(await correction(member, 3)));
  await converged(5);
  expect(player.state.effects!.pending).toEqual([original]);
  await player.send({ type: "effect", values: { type: "resolve", pendingId: original.id,
    revision: original.revision, outcome: "failure" } });
  await converged(6);
  expect(player.state.effects).toMatchObject({ pending: [], applications: [] });
  const offered = await correction(member, 6);
  await control([]);
  const before = await journal();
  expect(await submit(player, request(player, confirm(offered)))).toMatchObject(refused);
  expect(await journal()).toEqual(before);
  expect(await stored()).toEqual(gm.state);
  await gm.send(confirm(await correction(undefined, 6)));
  await converged(7);
  expect(gm.state.effects!.pending).toEqual([original]);
  expect(gm.state.entityStates[0].isConcentrating).toBe(true);
});

test("Undo and Redo of an extra turn restore its occurrence, clocks and reaction, and a fresh advance is a new turn", async () => {
  const { gm, member, host, connect, stored, advance, request, submit, correct, acting, occurrence } = await twoTurnTable([22, 17, 8], 12);
  await gm.send({ type: "effect", values: { type: "apply", source: 1, targets: [{ instanceId: 0 }], preset: {
    name: "Venom", duration: { kind: "nextTurn", anchor: "target", boundary: "end" },
    saves: [{ ability: "con", dc: { kind: "fixed", value: 15 }, anchor: "target", boundary: "end",
      onSuccess: "endRecipient", onFailure: "continue" }] } } });
  await gm.send(advance(gm.state, "failure"));
  await gm.send(reactionMark(gm.state, 0));
  const at17 = await stored();
  await gm.send(advance());
  const at12 = await stored();
  const start12 = gm.state.version;
  const grant = advance(gm.state, "failure");
  await gm.send(grant);
  const at8 = await stored();
  const end12 = gm.state.version;
  expect([at17, at12, at8].map(board => [acting(board)[1], reactionSpent(board, 0), board.effects!.applications.length]))
    .toEqual([["actor:1", true, 1], ["extra:0", false, 1], ["actor:2", false, 0]]);

  expect(await correct(end12)).toBe("undo");
  expect(reversible(await stored())).toEqual(reversible(at12));
  await expect(submit(gm, request(grant))).resolves.toMatchObject({ success: false });
  expect(await correct(start12)).toBe("undo");
  expect(reversible(await stored())).toEqual(reversible(at17));

  // Redo asks nothing and brings back the recorded turns, also from storage.
  expect(await correct(start12)).toBe("redo");
  await member.waitForVersion(gm.state.version);
  gm.socket.disconnect();
  await gm.reconnect();
  expect(await correct(end12)).toBe("redo");
  await member.waitForVersion(gm.state.version);
  expect(member.state).toEqual(gm.state);
  expect(reversible(await stored())).toEqual(reversible(at8));

  await correct(end12);
  await closeSocketServers();
  const fresh = await (await connect())(host);
  expect(acting(fresh.state)).toEqual([1, "extra:0"]);
  await fresh.send(advance(fresh.state, "success"));
  expect(acting(fresh.state)).toEqual([1, "actor:2"]);
  expect(occurrence(fresh.state)).toBeGreaterThan(at8.roster.schedule.occurrence!.id);
});

test("Undo of a turn takes back what was answered with it and nothing answered before, also into and out of a shared turn", async () => {
  const { gm, host, player, connect, stored, advance, correct, acting } = await twoTurnTable([22, 17, 8], 12);
  const command = (values: Extract<DnD5eEncounterEvent, { type: "effect" }>["values"]) => gm.send({ type: "effect", values });
  const save = (boundary: "start" | "end") => ({ ability: "con" as const, dc: { kind: "fixed" as const, value: 15 }, anchor: "target" as const, boundary,
    onSuccess: "endRecipient" as const, onFailure: "continue" as const });
  await gm.send({ type: "roster", values: { expectedVersion: gm.state.version, command: { type: "group", name: "Pair", memberIds: [1, 2], rollerId: 1 } } });
  await command({ type: "apply", source: 0, targets: [{ instanceId: 1 }], concentration: "replace", preset: { name: "Ward", concentration: true } });
  await command({ type: "apply", source: 1, targets: [{ instanceId: 2 }], preset: { name: "Dread", saves: [save("start")] } });
  for (const name of ["Passed", "Failed", "Later"]) {
    await command({ type: "apply", source: 1, targets: [{ instanceId: 0 }], preset: { name, saves: [save("end")] } });
  }
  // One check of the hits is answered by its own action, the other one with the turn.
  await gm.send(damage(0, 4));
  await gm.send(damage(0, 6));
  const [earlier] = gm.state.effects!.pending;
  await command({ type: "resolve", pendingId: earlier.id, revision: earlier.revision, outcome: "success" });
  await gm.send({ type: "schedule", values: { type: "create", id: 1, plan: { text: "Gate", round: 1, repeat: false, count: 20, side: "end" } } });

  const names = (state = gm.state) => state.effects!.applications.map(app => app.snapshot.name);
  const before = await stored();
  const asked = pendingForTurn(before);
  expect(asked).toHaveLength(4);
  const outcomes: Record<string, "success" | "failure" | undefined> = { Passed: "success", Failed: "failure", Later: undefined, Ward: "failure" };
  const request = advance();
  await gm.send({ ...request, values: { ...request.values, defer: true,
    reminders: forecastReminders(before).map(({ reminderId, round, revision }) => ({ reminderId, round, revision, done: true as const })),
    resolutions: asked.flatMap(({ id, revision, applicationId }) => {
      const outcome = outcomes[before.effects!.applications.find(app => app.id === applicationId)!.snapshot.name];
      return outcome ? [{ pendingId: id, revision, outcome }] : [];
    }) } });
  const turn = gm.state.version;
  const after = await stored();
  expect(acting(after)).toEqual([1, "group:1"]);
  expect(names(after)).toEqual(["Dread", "Failed", "Later"]);
  expect(after.entityStates[0].isConcentrating).toBe(false);
  expect(after.effects!.pending.map(({ instanceId, status }) => [instanceId, status])).toEqual([[0, "deferred"], [2, "due"]]);
  expect(after.schedule!.due).toMatchObject([{ text: "Gate", settled: true }]);

  expect(await correct(turn)).toBe("undo");
  const undone = await stored();
  expect(reversible(undone)).toEqual(reversible(before));
  expect(pendingForTurn(undone).map(row => [row.applicationId, row.recipientId, row.turn])).toEqual(asked.map(row => [row.applicationId, row.recipientId, row.turn]));
  expect(await correct(turn)).toBe("redo");
  expect(reversible(await stored())).toEqual(reversible(after));

  // The shared turn ends with a check left over, and comes back whole on a server that restarted.
  const controllers = [0, 1].map(() => ({ controllerUserIds: [player.user.id], controllerRevision: 1 }));
  const leave = advance(gm.state, "failure");
  await gm.send({ ...leave, values: { ...leave.values, controllers } });
  const left = gm.state.version;
  const extra = await stored();
  expect(acting(extra)).toEqual([1, "extra:0"]);
  await closeSocketServers();
  const fresh = await (await connect())(host);
  await fresh.send({ type: "history", values: await offered(host, left) });
  expect(reversible(await stored())).toEqual(reversible(after));
  await fresh.send({ type: "history", values: await offered(host, left) });
  expect(reversible(await stored())).toEqual(reversible(extra));

  async function offered(account: typeof host, version: number) {
    const page = (await asToken(createHttpAgent().get(`/api/dnd5e/encounters/${gm.state.id}/history`), account.token).expect(200)).body as EncounterHistory;
    const { correction } = page.entries.find(entry => entry.version === version)!;
    if (!correction?.ok) throw new Error(`No correction for version ${version}`);
    return correction.preview;
  }
});
