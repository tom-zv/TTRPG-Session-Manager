import { reviewed } from "../../fixtures/lifecycle.js";
import { afterEach, expect, test, vi } from "vitest";
import type { RowDataPacket } from "mysql2";
import type { CampaignCombatStats, EncounterCombatStats } from "shared/DTO/combatStats.js";
import type { EncounterHistory, RewindPreview } from "shared/DTO/encounterHistory.js";
import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import type { DamagePreview } from "shared/domain/encounters/dnd5e/combat/damagePreview.js";
import type { DamageRequest } from "shared/domain/encounters/dnd5e/combat/damageRequest.js";
import type { RosterRequest } from "shared/domain/encounters/dnd5e/combat/rosterRequest.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { pendingForTurn } from "shared/domain/encounters/dnd5e/combat/triggers.js";
import { currentSlot } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import type { SocketAck } from "shared/sockets/types.js";
import currentEncounterModel from "src/api/campaigns/currentEncounterModel.js";
import { upsertCatalogEffect } from "src/api/compendium/effects/effectService.js";
import snapshots from "src/api/encounters/dnd5e/dnd5eEncounterSnapshotsModel.js";
import encounterService from "src/api/encounters/encounterService.js";
import actionModel from "src/api/encounters/history/actionModel.js";
import { readPcCurrentHp, readPcSheetRow } from "src/api/pcSheets/pcSheetModel.js";
import { corePool, dnd5ePool, withTransaction } from "src/db.js";
import { addEntity, damage, encounterRequest, removeEntity, turnRequest } from "../../fixtures/encounters.js";
import { createCompendium } from "../../support/compendium.js";
import { asToken, createHttpAgent } from "../../support/http.js";
import { joinEncounter, scriptedEncounterClient } from "../../support/scriptedEncounterClient.js";
import { closeSocketServers, emitWithAck, startSocketServer } from "../../support/socket.js";

afterEach(() => vi.restoreAllMocks());

const start = { type: "startCombat", values: {} } satisfies DnD5eEncounterEvent;
type Client = Awaited<ReturnType<typeof scriptedEncounterClient>>;
const submit = (client: Client, request: ReturnType<typeof encounterRequest>) =>
  emitWithAck(client.socket, "encounter:request", request) as Promise<SocketAck>;

async function table() {
  const { gm: host, player, campaign, send, createEntity, joinParty } = await createCompendium();
  const id = await encounterService.insertEncounter("dnd5e", {
    system_id: await encounterService.getSystemId("dnd5e"), campaign_id: campaign.id, name: "Pass", gm_notes: [],
  }, host.user);
  const pc = (await createEntity("Elara", { role: "pc", hp: 20 })).templateId;
  await joinParty(pc);
  const guard = (await createEntity("Guard", { hp: 10 })).templateId;
  const assign = (template: number, userIds: number[]) =>
    send("put", `/entities/${template}/controllers`, { userIds }).expect(200);
  await assign(pc, [player.user.id]);

  const path = `/encounters/${id}`;
  const history = async (token = host.token) =>
    (await send("get", path + "/history", undefined, token).expect(200)).body as EncounterHistory;
  const stats = async (token = host.token) =>
    (await send("get", path + "/stats", undefined, token).expect(200)).body as EncounterCombatStats;
  const journal = async () => actionModel.listAfter((await actionModel.currentRun(id, dnd5ePool))!, 0, dnd5ePool);
  const rewind = async (operationId: string) =>
    (await send("get", `${path}/history/${operationId}/rewind-preview`).expect(200)).body as RewindPreview;
  const sheet = () => readPcSheetRow(dnd5ePool, pc);
  const carry = () => readPcCurrentHp(dnd5ePool, pc);

  let server = await startSocketServer();
  const join = async (account = player) =>
    scriptedEncounterClient(await server.connect("/encounter", account.token), id, account.user.username);
  const gm = await join(host);
  const roster = (command: RosterRequest): DnD5eEncounterEvent =>
    ({ type: "roster", values: { expectedVersion: gm.state.version, command } });
  const request = (...events: DnD5eEncounterEvent[]) => encounterRequest(events, { encounterId: id, baseVersion: gm.state.version });
  async function converged(member: Client, version: number) {
    await Promise.all([gm.waitForVersion(version), member.waitForVersion(version)]);
    expect(member.state).toEqual(gm.state);
    // End freezes the live cursor, while persisted non-running boards have no pending turns.
    const stored = gm.state.phase === "ended"
      ? { ...gm.state, roster: { ...gm.state.roster, schedule: { actNext: [], remaining: [] } } }
      : gm.state;
    expect(await snapshots.getSnapshot(id)).toEqual(stored);
    const fresh = await server.connect("/encounter", host.token);
    expect(await joinEncounter(fresh, id)).toEqual(gm.state);
    fresh.disconnect();
  }
  async function restart() {
    await closeSocketServers();
    server = await startSocketServer();
    return { gm: await join(host), member: await join() };
  }
  return { gm, host, player, campaign, path, pc, createEntity, joinParty, guard, assign, send, history, stats, journal, rewind,
    sheet, carry, join, roster, request, converged, restart };
}

test.each([0, 4])("a released PC reclaims current carry after %i sheet damage without reopening a rewind", async amount => {
  const { gm, pc, guard, campaign, send, join, carry, sheet, journal, history, rewind, request, converged, stats } = await table();
  await gm.send([addEntity(pc), addEntity(guard), start]);
  const member = await join();
  await member.send(damage(0, 3));
  await converged(member, 2);
  const hit = (await journal()).at(-1)!;
  const offer = (await history()).entries[0].correction;
  if (!offer?.ok) throw new Error("Missing initial undo");
  await gm.send(removeEntity(0));
  const released = await sheet();
  expect(released.binding).toBeNull();
  expect(await carry()).toBe(17);
  expect(await rewind(hit.operationId)).toMatchObject({ ok: false, reason: "handoff" });
  if (amount) {
    const path = `/entities/${pc}/pc-sheet`;
    const query = `?campaignId=${campaign.id}`;
    const { revisions } = (await send("get", path + query).expect(200)).body as PcSheet;
    await send("post", path + "/commands" + query, { kind: "damage", amount, expected: revisions }).expect(200);
  }
  await gm.send(addEntity(pc));
  const rebound = await sheet();
  expect(rebound.binding).toEqual({ encounterId: gm.state.id, instanceId: 2 });
  expect(rebound.carryRevision === released.carryRevision).toBe(amount === 0);
  expect(await carry()).toBe(17 - amount);
  expect(await rewind(hit.operationId)).toMatchObject({ ok: false, reason: "handoff" });
  const rows = await journal();
  expect(await submit(gm, request({ type: "history", values: offer.preview }))).toMatchObject({ success: false });
  await converged(member, 4);
  expect(member.state.entityStates.find(row => row.instanceId === 2)?.currentHp).toBe(17 - amount);
  expect(await sheet()).toEqual(rebound);
  expect(await journal()).toEqual(rows);
  expect((await stats()).events).toMatchObject([{ operationVersion: 2, effectiveAmount: 3 }]);
});

test.each(["middle", "last"])("at the %s slot only a refreshed shared turn can settle saves and admit a partial wave", async position => {
  const { gm, pc, guard, player, assign, send, join, roster, request, converged, journal, history, stats, restart } = await table();
  await assign(guard, [player.user.id]);
  const addGuard = (inReserve: boolean) => roster({ type: "add", templateId: guard, inReserve });
  await gm.send([
    roster({ type: "add", templateId: pc }), addGuard(false),
    addGuard(true), addGuard(true), addGuard(true), addGuard(true),
    ...(position === "middle" ? [addGuard(false), addGuard(false),
      roster({ type: "initiative", instanceId: 6, initiative: 7 }),
      roster({ type: "initiative", instanceId: 7, initiative: 20 })] : []),
    roster({ type: "group", memberIds: [0, 1], name: "Vanguard", rollerId: 0 }),
    roster({ type: "initiative", instanceId: 0, initiative: 10 }),
    roster({ type: "group", memberIds: [2, 3, 4], name: "Wave", rollerId: 2 }),
    roster({ type: "initiative", instanceId: 2, initiative: 18 }),
    roster({ type: "initiative", instanceId: 5, initiative: 16 }),
  ]);
  const presetId = await withTransaction(dnd5ePool, db => upsertCatalogEffect(db, {
    importKey: "pack:binding", importRevision: "v1", preset: { name: "Binding", saves: [{
      ability: "wis", dc: { kind: "fixed", value: 14 }, boundary: "end", anchor: "target",
      onSuccess: "endRecipient", onFailure: "continue",
    }] },
  }));
  await gm.send({ type: "effect", values: { type: "preset", effect: { kind: "library", id: presetId, revision: 1 }, source: "manual",
    targets: [{ instanceId: 0 }, { instanceId: 1 }] } });
  await gm.send({ type: "effect", values: { type: "apply", source: "manual", targets: [{ instanceId: 0 }],
    preset: { name: "Ward", duration: { kind: "nextTurn", anchor: "target", boundary: "end" } } } });
  await gm.send(start);
  const member = await join();
  const run = (await history(player.token)).runId!;
  if (position === "middle") {
    await gm.send(turnRequest(gm.state, run, [{ controllerUserIds: [player.user.id], controllerRevision: 1 }]));
  }
  await gm.send([
    roster({ type: "deploy", memberIds: [5], timing: "normal", hidden: false }),
    roster({ type: "deploy", memberIds: [2, 3], timing: "actNext", hidden: false }),
  ]);
  const deployed = position === "middle" ? 6 : 5;
  await converged(member, deployed);
  expect(currentSlot(rosterState(gm.state))?.memberIds).toEqual([0, 1]);
  expect(gm.state.effects!.applications.map(app => app.snapshot.name)).toEqual(["Binding", "Ward"]);
  async function grant() {
    const response = await send("post", "/entities/batch", { entityIds: [pc, guard] }, player.token).expect(200);
    const { entities } = response.body as { entities: DnD5eEntityDetails[] };
    const controllers = [pc, guard].map(template => {
      const entity = entities.find(row => row.templateId === template)!;
      return { controllerUserIds: entity.controllerUserIds!, controllerRevision: entity.controllerRevision! };
    });
    const due = pendingForTurn(rosterState(member.state));
    expect(due.map(check => check.instanceId)).toEqual([0, 1]);
    const { values } = turnRequest(member.state, run, controllers);
    return { ...values, defer: true, pendingIds: due.map(check => String(check.id)),
      resolutions: [{ pendingId: due[0].id, revision: due[0].revision, outcome: "success" as const }] };
  }
  const stale = await grant();
  const before = await journal();
  await assign(guard, []);
  await assign(guard, [player.user.id]);
  for (const client of [gm, member]) {
    expect(await submit(client, request({ type: "advanceTurn", values: stale }))).toMatchObject({ success: false });
  }
  await converged(member, deployed);
  expect(await journal()).toEqual(before);
  member.socket.disconnect();
  await member.reconnect();
  const fresh = await grant();
  expect(fresh.controllers[1].controllerRevision).toBeGreaterThan(stale.controllers[1].controllerRevision);
  const advance = () => request({ type: "advanceTurn", values: fresh });
  const attempts = [advance(), advance()];
  const results = await Promise.all([submit(gm, attempts[0]), submit(member, attempts[1])]);
  expect(results).toEqual(expect.arrayContaining([{ success: true }, expect.objectContaining({ success: false })]));
  const winner = results.findIndex(result => result.success);
  expect(await submit([gm, member][winner], attempts[winner])).toEqual({ success: true });
  await converged(member, deployed + 1);
  expect(member.state.currentRound).toBe(1);
  expect(member.state.turnGeneration).toBe(fresh.token.turnGeneration + 1);
  expect(member.state.effects).toMatchObject({
    applications: [{ snapshot: { name: "Binding" }, recipients: [{ instanceId: 1 }] }],
    pending: [{ instanceId: 1, status: "deferred" }],
  });
  expect(member.state.entityStates[4].inReserve).toBe(true);
  expect(currentSlot(rosterState(member.state))?.memberIds).toEqual([2, 3]);
  expect((await journal()).slice(before.length)).toMatchObject([{
    version: deployed + 1, causedByRequestId: attempts[winner].requestId,
    appliedEvents: [{ type: "nextTurn" }, { type: "effectChange" }],
  }]);
  const resumed = await restart();
  expect(resumed.member.state).toEqual(gm.state);
  expect(resumed.gm.state).toEqual(gm.state);
  async function finishWave(round: number, next: number[]) {
    const board = rosterState(resumed.member.state);
    const controllers = currentSlot(board)!.memberIds.map(() => fresh.controllers[1]);
    await resumed.member.send(turnRequest(board, run, controllers));
    await resumed.gm.waitForVersion(board.version + 1);
    expect(resumed.gm.state).toEqual(resumed.member.state);
    expect(await snapshots.getSnapshot(board.id)).toEqual(resumed.gm.state);
    expect(resumed.gm.state.currentRound).toBe(round);
    expect(currentSlot(rosterState(resumed.gm.state))?.memberIds).toEqual(next);
  }
  if (position === "middle") {
    await finishWave(1, [6]);
    await finishWave(2, [7]);
  }
  await finishWave(2, [2, 3]);
  await finishWave(2, [5]);
  expect(await stats()).toMatchObject({ totalRounds: 2, events: [] });
});

test("a failed batch, undo, missed End and reset agree on the PC's transferred HP and effective hits", async () => {
  const { gm, host, player, campaign, pc, guard, join, path, journal, history, stats, roster, request, converged, sheet, carry, restart } = await table();
  await gm.send([addEntity(pc), addEntity(guard), addEntity(guard),
    { type: "setHidden", values: { targetId: 2, hidden: true } },
    { type: "updateEncounterSettings", values: { patch: { automation: { zeroHpTransfer: "auto" } } } },
    { type: "setTempHp", values: { targetId: 1, tempHp: 2 } }, start]);
  const member = await join();
  await gm.send({ type: "effect", values: { type: "apply", source: 0, targets: [{ instanceId: 0 }],
    preset: { name: "Focus", concentration: true } } });
  await converged(member, 2);
  const batch = request(damage(0, 4), damage(1, 14));
  const initial = await journal();
  const binding = await sheet();
  const opening = gm.state;
  const append = actionModel.append;
  vi.spyOn(actionModel, "append").mockImplementationOnce(async (...args) => {
    await append(...args);
    throw new Error("Interrupted batch");
  });
  expect(await submit(gm, batch)).toEqual({ success: false, error: "Interrupted batch" });
  await converged(member, 2);
  expect(gm.state).toEqual(opening);
  expect(await journal()).toEqual(initial);
  expect(await sheet()).toEqual(binding);
  expect((await stats()).events).toEqual([]);

  expect(await submit(gm, batch)).toEqual({ success: true });
  await converged(member, 3);
  expect(member.state.effects!.pending).toMatchObject([{ instanceId: 0 }]);
  expect(member.state.entityStates[1]).toMatchObject({ inGrave: true, currentHp: 0, tempHp: 0 });
  expect((await stats()).events).toMatchObject([
    { operationVersion: 3, effectiveAmount: 4 },
    { operationVersion: 3, effectiveAmount: 10, tempHpAbsorbed: 2, overkillAmount: 2, causedKill: true },
  ]);
  await gm.send(damage(2, 1));
  const undo = (await history()).entries.find(entry => entry.version === 3)!.correction;
  if (!undo?.ok) throw new Error("Missing batch undo");
  const oldUndo = request({ type: "history", values: undo.preview });
  expect(await submit(gm, oldUndo)).toEqual({ success: true });
  await converged(member, 5);
  member.socket.disconnect();
  await member.reconnect();
  expect(member.state).toEqual(gm.state);
  expect(member.state.entityStates).toMatchObject([
    { currentHp: 20 }, { currentHp: 10, tempHp: 2, inGrave: false }, { currentHp: 9 },
  ]);
  expect(member.state.effects!.pending).toEqual([]);
  expect((await journal()).slice(-3)).toMatchObject([
    { version: 3, isEffective: false }, { version: 4, isEffective: true }, { reversal: { kind: "undo" } },
  ]);
  expect((await stats()).events).toMatchObject([{ operationVersion: 4 }]);

  const observer = await join(host);
  observer.drop(7);
  await gm.send(damage(0, 3));
  await gm.send(await reviewed(gm.state.id, "endCombat"));
  await converged(member, 7);
  expect(await carry()).toBe(17);
  expect((await sheet()).binding).toBeNull();
  const ended = await history(player.token);
  expect(ended.entries).toContainEqual(expect.objectContaining({ version: 6, isEffective: true }));
  expect(ended.entries.some(entry => entry.version === 4)).toBe(false);
  expect(ended.entries.some(entry => entry.version === 3 && entry.isEffective)).toBe(false);
  expect(ended.entries.every(entry => entry.correction === null)).toBe(true);
  const seen = await stats(player.token);
  expect(seen.events).toMatchObject([{ operationVersion: 6, effectiveAmount: 3 }]);
  await asToken(createHttpAgent().patch(`/api/dnd5e${path}/combat-events/${seen.events[0].id}`), host.token)
    .send({ isVoided: true }).expect(200);
  expect((await stats()).events).toMatchObject([{ operationVersion: 4 }, { operationVersion: 6, isVoided: true }]);
  expect(await carry()).toBe(17);

  const readFinal = async () => ({
    journal: await journal(), history: await history(), stats: await stats(), sheet: await sheet(), carry: await carry(),
    selected: await currentEncounterModel.getCurrentEncounterId(campaign.id),
    members: (await corePool.execute<RowDataPacket[]>(
      "SELECT entity_id, copies FROM core.encounter_entities WHERE encounter_id = ? ORDER BY entity_id", [gm.state.id]))[0],
  });
  const final = await readFinal();
  expect(final.selected).toBe(gm.state.id);
  const lateEdits: DnD5eEncounterEvent[][] = [
    [damage(0, 5)], [{ type: "setInitiative", values: { targetId: 0, initiative: 20 } }],
    [{ type: "updateEncounterSettings", values: { patch: { automation: { zeroHpTransfer: "manual" } } } }],
    [addEntity(guard)], [{ type: "addParty", values: {} }], [removeEntity(1)], [roster({ type: "add", templateId: guard })],
    [{ type: "resetEncounter", values: {} }, start, { type: "endCombat", values: {} }, damage(0, 5)],
  ];
  for (const events of lateEdits) {
    expect(await submit(gm, request(...events)))
      .toMatchObject({ success: false, error: expect.stringMatching(events.length > 1 ? /separately/ : /Combat has ended/) });
  }
  expect(await submit(gm, request({ type: "effect", values: {
    type: "apply", source: "manual", targets: [{ instanceId: 0 }], preset: { name: "Late" },
  } }))).toMatchObject({ success: false });
  // A repeated delivery of an accepted request is only acknowledged. A new reversal is refused.
  expect(await submit(gm, oldUndo)).toEqual({ success: true });
  expect(await submit(gm, request({ type: "history", values: undo.preview }))).toMatchObject({ success: false });
  await converged(member, 7);
  expect(await readFinal()).toEqual(final);

  await gm.send(await reviewed(gm.state.id, "resetEncounter"));
  await converged(member, 8);
  await observer.waitForVersion(8);
  expect(observer.joins).toEqual([5, 8]);
  expect(observer.applied).toEqual([6]);
  expect(observer.state).toEqual(gm.state);
  expect(gm.state).toMatchObject({ phase: "setup", effects: { pending: [], applications: [] } });
  expect(gm.state.entityStates[0].currentHp).toBe(17);
  expect(await journal()).toEqual([]);
  await gm.send(start);
  await converged(member, 9);
  const resumed = await restart();
  expect(await submit(resumed.gm, oldUndo)).toMatchObject({ success: false });
  expect(resumed.gm.state).toEqual(gm.state);
  expect(resumed.member.state).toEqual(gm.state);
  expect((await stats()).events).toEqual([]);
  expect(await journal()).toMatchObject([{ version: 9 }]);
});

test("redo after restart preserves a skipped expiry even with automation enabled again", async () => {
  const { gm, pc, guard, player, join, converged, journal, history, rewind, restart } = await table();
  await gm.send([addEntity(pc), addEntity(guard)]);
  await gm.send({ type: "effect", values: { type: "apply", source: "manual", targets: [{ instanceId: 0 }],
    preset: { name: "Light", duration: { kind: "nextTurn", anchor: "target", boundary: "end" } } } });
  await gm.send(start);
  const member = await join();
  const opening = member.state;
  expect(opening.effects!.applications[0].recipients[0].clock).toMatchObject({ waitingForStart: false, remaining: 1 });
  const expiry = (enabled: boolean): DnD5eEncounterEvent =>
    ({ type: "updateEncounterSettings", values: { patch: { automation: { expiry: enabled } } } });
  await gm.send(expiry(false));
  const run = (await journal())[0].runId;
  await gm.send(turnRequest(gm.state, run, [{ controllerUserIds: [player.user.id], controllerRevision: 1 }]));
  const [, toggle, turn] = await journal();
  expect(turn.appliedEvents).toEqual([{ type: "nextTurn", values: {} }]);
  expect((await history()).entries.find(entry => entry.version === toggle.version)?.correction)
    .toEqual({ ok: false, reason: "dependency", blockerId: turn.operationId });
  await gm.send(expiry(true));
  await converged(member, 6);
  const skipped = member.state;
  expect(skipped.currentTurn).toBe(1);
  expect(skipped.effects).toEqual(opening.effects);
  const review = await rewind(toggle.operationId);
  if (!review.ok) throw new Error(review.reason);
  expect(review.preview.targets).toHaveLength(3);
  await gm.send({ type: "history", values: review.preview });
  await converged(member, 7);
  expect(member.state).toEqual({ ...opening, version: 7, turnGeneration: member.state.turnGeneration });
  const resumed = await restart();
  const redo = (await history()).entries.find(entry => entry.version === toggle.version)?.correction;
  if (!redo?.ok) throw new Error("Missing suffix redo");
  await resumed.gm.send({ type: "history", values: redo.preview });
  await resumed.member.waitForVersion(8);
  expect(resumed.member.state).toEqual({ ...skipped, version: 8, turnGeneration: resumed.member.state.turnGeneration });
  expect(resumed.gm.state).toEqual(resumed.member.state);
  expect(await snapshots.getSnapshot(opening.id)).toEqual(resumed.member.state);
});

test("A two-target hit whose accepted reply is lost is one action in every read, and an unattributed hit stays apart from it", async () => {
  const { gm, host, player, campaign, path, createEntity, joinParty, assign, send, join, request, converged, journal, history, stats } = await table();
  const MIRA = 0, SCOUT = 1, GUARD = 2;
  const mira = (await createEntity("Mira", { role: "pc", hp: 24 })).templateId;
  await joinParty(mira);
  await assign(mira, [player.user.id]);
  const scout = (await createEntity("Scout", { hp: 18 })).templateId;
  const guard = (await createEntity("Guard", { hp: 36, resistances: [{ damageType: "fire" }] })).templateId;
  await gm.send([addEntity(mira), addEntity(scout), addEntity(guard),
    { type: "setTempHp", values: { targetId: GUARD, tempHp: 2 } }, start]);
  const member = await join();

  async function review(sourceId: number | "none", shares: Record<number, "full" | "half">, roll: object) {
    const order = Object.keys(shares).map(Number);
    const facts = (await send("get", `${path}/damage-preview?campaignId=${campaign.id}&sourceId=${sourceId}&targetIds=${order.join(",")}`)
      .expect(200)).body as DamagePreview;
    return request({ type: "reviewDamage", values: {
      encounterId: facts.encounterId, runId: facts.runId, source: facts.source,
      actionSource: facts.source ? { kind: "combatant", instanceId: facts.source.instanceId } : { kind: "unknown" }, ...roll,
      recipients: facts.recipients.map(row => ({ ...row, share: shares[row.recipient.instanceId] })),
    } as unknown as DamageRequest });
  }
  const campaignStats = async (token = host.token, query = "?includeRunning=true") =>
    (await asToken(createHttpAgent().get(`/api/campaigns/${campaign.id}/stats${query}`), token).expect(200)).body as CampaignCombatStats;
  const everyRead = async () => ({
    board: await snapshots.getSnapshot(gm.state.id), journal: await journal(), activity: await history(),
    stats: await stats(), campaign: await campaignStats(),
  });

  const roll = { mode: "rolled", expression: "5 + 9", portions: [{ amount: 5, damageType: "fire" }, { amount: 9, damageType: null }] };
  const spell = await review(MIRA, { [SCOUT]: "full", [GUARD]: "half" }, roll);
  // The hit commits, but neither its reply nor its broadcast reaches the sender.
  gm.drop(2);
  gm.socket.emit("encounter:request", spell, () => undefined);
  await member.waitForVersion(2);
  gm.socket.disconnect();
  expect(gm.state.version).toBe(1);
  await gm.reconnect();
  await converged(member, 2);
  expect(gm.applied).toEqual([1]);

  const recovered = await everyRead();
  expect(recovered.board!.entityStates).toMatchObject([{ currentHp: 24 }, { currentHp: 4 }, { currentHp: 33, tempHp: 0 }]);
  expect(recovered.journal).toHaveLength(2);
  expect(recovered.journal[1]).toMatchObject({ causedByRequestId: spell.requestId, isEffective: true });
  const [action] = recovered.activity.entries;
  expect(action).toMatchObject({ version: 2, summary: "Damage 14 / 5" });
  // Fire 5 halves to 2 and resistance leaves 1. The other 9 halves to 4.
  expect(action.results).toMatchObject([
    { name: "Scout", event: { sourceName: "Mira", rawAmount: 14, effectiveAmount: 14, tempHpAbsorbed: 0, overkillAmount: 0 } },
    { name: "Guard", event: { sourceName: "Mira", rawAmount: 5, effectiveAmount: 3, tempHpAbsorbed: 2, overkillAmount: 0 } },
  ]);
  expect(action.results.map(result => result.event)).toEqual(recovered.stats.events);
  expect(recovered.stats.sideTotals.party).toMatchObject({ damageDealt: 17, damageTaken: 0 });
  expect(recovered.campaign.partyStats).toMatchObject([{ name: "Mira", damageDealt: 17, hitsLanded: 2 }]);
  // A player's Activity names the hit without the amounts their board hides, and has no statistics yet.
  expect((await history(player.token)).entries[0]).toMatchObject({ operationId: action.operationId, summary: "Damage", results: [] });
  await send("get", path + "/stats", undefined, player.token).expect(403);

  // The guard's defenses changed after this one was reviewed.
  const outdated = await review(MIRA, { [SCOUT]: "full", [GUARD]: "half" }, roll);
  await send("put", `/entities/${guard}?campaignId=${campaign.id}`, { data: { resistances: [] } }).expect(200);
  expect(await submit(gm, outdated)).toMatchObject({ success: false, error: expect.stringMatching(/^The hit changed/) });
  await converged(member, 2);
  expect(await everyRead()).toEqual(recovered);

  expect(await submit(gm, await review("none", { [MIRA]: "full" }, { mode: "resolved", expression: "8", amount: 8 }))).toEqual({ success: true });
  await converged(member, 3);
  expect(gm.state.entityStates.map(row => row.currentHp)).toEqual([16, 4, 33]);
  const mirasRow = { name: "Mira", damageDealt: 17, damageTaken: 8, healingDone: 0, healingReceived: 0 };
  const live = await stats();
  expect(live.combatants.find(row => row.name === "Mira")).toMatchObject(mirasRow);
  expect(live.events.at(-1)).toMatchObject({ targetInstanceId: MIRA, sourceKind: "unknown", actor: null, effectiveAmount: 8 });
  expect(live.attribution).toMatchObject({ totalDamageEvents: 3, attributedDamageEvents: 2, unattributedDamageEvents: 1 });
  expect((await campaignStats()).partyStats).toMatchObject([mirasRow]);

  await gm.send(await reviewed(gm.state.id, "endCombat"));
  await converged(member, 4);
  expect((await stats(player.token)).combatants.find(row => row.name === "Mira")).toMatchObject(mirasRow);
  expect(await campaignStats(player.token, "")).toMatchObject({
    partyStats: [mirasRow], enemySummary: { totalDamageTaken: 17, totalDamageDealt: 0 }, attribution: { unattributedDamageEvents: 1 },
  });
});
