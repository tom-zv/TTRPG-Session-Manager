import { expect, test } from "vitest";
import type { EncounterHistory } from "shared/DTO/encounterHistory.js";
import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import type { ApplicationIntent } from "shared/domain/encounters/dnd5e/combat/applicationEvents.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import type { RosterRequest } from "shared/domain/encounters/dnd5e/combat/rosterRequest.js";
import { pendingForTurn } from "shared/domain/encounters/dnd5e/combat/triggers.js";
import { currentSlot, scheduledSuccessor } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import type { DnD5eEncounterEvent, TurnAdvance } from "shared/domain/encounters/dnd5e/events/types.js";
import snapshots from "src/api/encounters/dnd5e/dnd5eEncounterSnapshotsModel.js";
import encounterService from "src/api/encounters/encounterService.js";
import actionModel from "src/api/encounters/history/actionModel.js";
import { readPcSheetRow } from "src/api/pcSheets/pcSheetModel.js";
import { dnd5ePool } from "src/db.js";
import { import5eToolsEntities } from "src/imports/5etools/5eToolsEntityImportService.js";
import { PrepActions } from "../../../../client/src/pages/EncounterManager/services/dnd5e/Actions/PrepActions.js";
import { addEntity, damage, encounterRequest, removeEntity, turnRequest } from "../../fixtures/encounters.js";
import { createCampaign, createGm, createPlayer } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";
import { asOlderServer } from "../../support/olderWithdrawals.js";
import { scriptedEncounterClient } from "../../support/scriptedEncounterClient.js";
import { emitWithAck, startSocketServer, waitForEvent } from "../../support/socket.js";
import type { EncounterOperation } from "shared/sockets/encounters/types.js";

const effect = (values: ApplicationIntent): DnD5eEncounterEvent => ({ type: "effect", values });
const deploy = (memberIds: number[], timing: "normal" | "actNext" = "normal"): RosterRequest =>
  ({ type: "deploy", memberIds, hidden: false, timing });

async function table() {
  const host = await createGm();
  const user = await createPlayer();
  const campaign = await createCampaign(host.user, { members: [user.user] });
  const id = await encounterService.insertEncounter("dnd5e", {
    system_id: await encounterService.getSystemId("dnd5e"), campaign_id: campaign.id, name: "Pass", gm_notes: [],
  }, host.user);
  const http = createHttpAgent();
  const imported = await import5eToolsEntities([
    { name: "Archer", source: "MM", dex: 14, hp: { average: 9, formula: "2d6 + 2" } },
    { name: "Guard", source: "MM", dex: 8, hp: { average: 6, formula: "special" } },
  ], {});
  const archer = imported.results[0].entityId!;
  const guard = imported.results[1].entityId!;
  const sockets = await startSocketServer();
  const join = async (token: string) => scriptedEncounterClient(await sockets.connect("/encounter", token), id, "Pass");
  const gm = await join(host.token);
  const player = () => join(user.token);
  const stored = async () => rosterState((await snapshots.getSnapshot(id))!);
  const run = async () => (await actionModel.currentRun(id, dnd5ePool))!;
  const journal = async () => actionModel.listAfter(await run(), 0, dnd5ePool);
  const history = async () => (await asToken(http.get(`/api/dnd5e/encounters/${id}/history`), host.token)
    .expect(200)).body as EncounterHistory;
  async function correct(version: number) {
    const offer = (await history()).entries.find(entry => entry.version === version)?.correction;
    if (!offer?.ok) throw new Error(`Missing correction for ${version}: ${offer?.reason}`);
    await gm.send({ type: "history", values: offer.preview });
  }
  const roster = (command: RosterRequest, expectedVersion = gm.state.version): DnD5eEncounterEvent =>
    ({ type: "roster", values: { expectedVersion, command } });
  const prep = new PrepActions(async (version, commands) => {
    await gm.send(commands.map(command => roster(command, version)), version);
    return true;
  });
  const start = () => gm.send({ type: "startCombat", values: {} });
  async function advance(changes: Partial<TurnAdvance> = {}) {
    const board = rosterState(gm.state);
    const controllers = currentSlot(board)!.memberIds.map(() => ({ controllerUserIds: [], controllerRevision: 0 }));
    const { values } = turnRequest(board, (await run()).runId, controllers);
    await gm.send({ type: "advanceTurn", values: { ...values, ...changes } });
  }
  async function refuse(client: typeof gm, ...events: DnD5eEncounterEvent[]) {
    const request = encounterRequest(events, { encounterId: id, baseVersion: gm.state.version });
    expect(await emitWithAck(client.socket, "encounter:request", request)).toMatchObject({ success: false });
  }
  return { host, campaign, http, id, gm, player, archer, guard, prep, roster, start, stored, journal, history,
    correct, advance, refuse };
}

test("A retained mixed pick replays its original rolls and one journal entry through retry, undo and redo", async () => {
  const { id, gm, player, archer, guard, prep, roster, start, stored, journal, correct, refuse } = await table();
  await prep.add(gm.state.version, [{ templateId: guard, initiative: 0 }]);
  await start();
  const peer = await player();
  const opening = await stored();
  const picks = [
    roster({ type: "add", templateId: archer, quantity: 2, inReserve: true, hp: "roll", initiative: "roll",
      group: { kind: "new", name: "Archers", rollerIndex: 2 } }),
    roster({ type: "add", templateId: guard, inReserve: true, group: { kind: "same", pickIndex: 0 } }),
    roster({ type: "add", templateId: archer }),
  ];
  await refuse(peer, ...picks);
  await refuse(gm, ...picks, roster({ type: "park", memberIds: [0] }));
  expect(await stored()).toEqual(opening);
  const request = encounterRequest(picks, { encounterId: id, baseVersion: opening.version });
  async function send(first = false) {
    const operation = waitForEvent(gm.socket, "encounter:operation");
    const receipt = expect.stringMatching(/ = -?\d+/);
    expect(await emitWithAck(gm.socket, "encounter:request", request)).toEqual(first
      ? { success: true, privateNotes: [receipt] } : { success: true });
    return (await operation)[0];
  }
  const original = await send(true);
  expect(original).not.toHaveProperty("privateNotes");
  const added = await stored();
  expect(added.roster.groups).toMatchObject([{ name: "Archers", memberIds: [1, 2, 3], rollerId: 3 }]);
  expect(added.entityStates).toHaveLength(5);
  for (const copy of added.entityStates.slice(1, 3)) {
    expect(copy.maxHp).toBeGreaterThanOrEqual(4);
    expect(copy.maxHp).toBeLessThanOrEqual(14);
    expect(copy.initiative).toBe(added.entityStates[3].initiative);
    expect(copy.initiativeEntered).toBe(true);
  }
  expect(await send()).toEqual(original);
  await refuse(gm, ...picks);
  expect(await stored()).toEqual(added);
  expect(await journal()).toMatchObject([{ kind: "startCombat" }, {
    causedByRequestId: request.requestId, version: opening.version + 1 }]);
  await correct(added.version);
  expect((await stored()).entityStates).toEqual(opening.entityStates);
  await correct(added.version);
  const redone = await stored();
  expect(redone.entityStates).toEqual(added.entityStates);
  expect(redone.roster).toEqual(added.roster);
  await peer.waitForVersion(redone.version);
  expect(peer.state).toEqual(redone);
  await prep.rollMissing(gm.state);
  const filled = await stored();
  expect(filled.entityStates[0].initiative).toBe(0);
  expect(filled.entityStates[4].initiative).toBeGreaterThanOrEqual(3);
  await prep.reroll(filled.version, 1);
  expect((await journal()).at(-1)?.appliedEvents).toMatchObject([
    { type: "rosterChange", values: { type: "initiative", instanceId: 1, initiative: expect.any(Number) } },
  ]);
});

test("A failed pick discards its PC claim, and release prevents restoring a parked copy over current carry", async () => {
  const { host, campaign, http, id, gm, guard, prep, roster, start, stored, journal, history, refuse } = await table();
  const other = await createCampaign(host.user);
  const response = await asToken(http.post(`/api/dnd5e/entities?campaignId=${other.id}`), host.token)
    .send({ data: { name: "Elara", role: "pc", hp: 14 }, placement: { campaignIds: [other.id], hidden: false } }).expect(201);
  const pc = (response.body as { entity: DnD5eEntityDetails }).entity.templateId;
  const binding = async () => (await readPcSheetRow(dnd5ePool, pc)).binding;
  const path = `/api/dnd5e/entities/${pc}/pc-sheet`;
  const query = `?campaignId=${other.id}`;
  async function setHp(hp: number) {
    const sheet = (await asToken(http.get(path + query), host.token).expect(200)).body as PcSheet;
    await asToken(http.post(path + "/commands" + query), host.token).send({ kind: "setHp", hp, expected: sheet.revisions }).expect(200);
  }
  await prep.add(gm.state.version, [{ templateId: guard, initiative: 10 }]);
  await start();
  const before = await stored();
  const add = roster({ type: "add", templateId: pc, quantity: 1 });
  await refuse(gm, add);
  await asToken(http.put(`/api/campaigns/${campaign.id}/party/${pc}`), host.token).expect(200);
  await refuse(gm, add, roster({ type: "add", templateId: guard, hp: "roll" }));
  // This mixed reserve group fails after the active PC has already been seeded.
  await refuse(gm, add,
    roster({ type: "add", templateId: guard, inReserve: true, group: { kind: "new", name: "Staged" } }),
    roster({ type: "add", templateId: guard, group: { kind: "same", pickIndex: 1 } }));
  expect(await binding()).toBeNull();
  expect(await stored()).toEqual(before);
  expect(await journal()).toHaveLength(1);
  await prep.add(gm.state.version, [{ templateId: pc, inReserve: true, initiative: 18 }]);
  expect(await binding()).toBeNull();
  await setHp(8);
  await gm.send(roster(deploy([1])));
  expect((await stored()).entityStates[1]).toMatchObject({ currentHp: 8, affiliation: "party" });
  expect(await binding()).toEqual({ encounterId: id, instanceId: 1 });
  await gm.send(damage(1, 2));
  await asOlderServer(() => gm.send(roster({ type: "park", memberIds: [1] })));
  const parked = await stored();
  expect(parked.roster.schedule.actNext).toEqual([]);
  expect(await binding()).toEqual({ encounterId: id, instanceId: 1 });
  await gm.send(removeEntity(1));
  const released = gm.state.version;
  expect(await binding()).toBeNull();
  expect((await history()).entries[0].correction).toMatchObject({ ok: false, reason: "handoff" });
  await setHp(4);
  await prep.add(gm.state.version, [{ templateId: pc, displayName: "Elara" }]);
  expect((await stored()).entityStates[1]).toMatchObject({ instanceId: 2, currentHp: 4 });
  expect(await binding()).toEqual({ encounterId: id, instanceId: 2 });
  const entries = (await history()).entries;
  for (const version of [parked.version, released, gm.state.version]) {
    expect(entries.find(e => e.version === version)?.correction).toMatchObject({ ok: false, reason: "handoff" });
  }
  expect((await journal()).at(-1)?.appliedEvents.map(event => event.type)).toEqual(["rosterChange", "seedPcVitals"]);
});

test("Elara finishes once before the archers, interrupted deployment waits, and tail inserts precede rollover", async () => {
  const { gm, player, guard, archer, prep, roster, start, stored, journal, correct, advance, refuse } = await table();
  await prep.add(gm.state.version, [
    { templateId: guard, displayName: "Elara", initiative: 10 },
    { templateId: guard, initiative: 7 },
    { templateId: archer, initiative: 18, quantity: 2, inReserve: true, group: { kind: "new", name: "Archers" } },
    { templateId: guard, initiative: 16, quantity: 2, inReserve: true, group: { kind: "new", name: "Guards" } },
    { templateId: guard, initiative: 12, inReserve: true },
    { templateId: guard, initiative: 3, inReserve: true },
    { templateId: archer, initiative: 20, inReserve: true },
  ]);
  await gm.send(effect({ type: "apply", source: "manual", targets: [{ instanceId: 0 }], preset: { name: "Binding",
    saves: [{ ability: "wis", dc: { kind: "fixed", value: 14 }, anchor: "target", boundary: "end",
      onSuccess: "endRecipient", onFailure: "continue" }] } }));
  await gm.send(effect({ type: "apply", source: "manual", targets: [{ instanceId: 0 }], preset: { name: "Brief",
    duration: { kind: "nextTurn", anchor: "target", boundary: "end" } } }));
  await refuse(gm, roster(deploy([2, 3], "actNext")));
  await start();
  const peer = await player();
  async function check(round: number, actor: number, next: number) {
    const board = await stored();
    expect([board.currentRound, currentSlot(board)?.initiative, scheduledSuccessor(board)?.initiative])
      .toEqual([round, actor, next]);
    await peer.waitForVersion(board.version);
    expect(peer.state).toEqual(board);
    expect(gm.state).toEqual(board);
    return board;
  }
  await gm.send([roster(deploy([4, 5])), roster(deploy([2, 3], "actNext"))]);
  const deployed = await check(1, 10, 18);
  const [due] = pendingForTurn(deployed);
  expect(pendingForTurn(deployed)).toMatchObject([{ instanceId: 0 }]);
  await advance({ pendingIds: [String(due.id)], resolutions: [{ pendingId: due.id, revision: due.revision, outcome: "failure" }] });
  const inserted = await check(1, 18, 7);
  expect(inserted.effects!.applications.map(app => app.snapshot.name)).toEqual(["Binding"]);
  expect(inserted.effects!.pending).toEqual([]);
  expect((await journal()).at(-1)?.appliedEvents).toMatchObject([
    { type: "nextTurn" }, { type: "effectChange", values: { results: [{ pendingId: due.id, outcome: "failure" }] } },
  ]);
  await correct(inserted.version);
  expect((await check(1, 10, 18)).effects!.applications).toEqual(deployed.effects!.applications);
  await correct(inserted.version);
  peer.socket.disconnect();
  await peer.reconnect();
  expect((await check(1, 18, 7)).effects).toEqual(inserted.effects);
  await gm.send(roster(deploy([6])));
  await check(1, 18, 7);
  await advance();
  await check(1, 7, 18);
  await gm.send(roster(deploy([7], "actNext")));
  await gm.send(roster(deploy([8], "actNext")));
  await check(1, 7, 3);
  await advance();
  await check(1, 3, 20);
  await advance();
  await check(1, 20, 20);
  await advance();
  const wrapped = await check(2, 20, 18);
  await correct(wrapped.version);
  peer.socket.disconnect();
  await peer.reconnect();
  await check(1, 20, 20);
  await correct(wrapped.version);
  await check(2, 20, 18);
  await advance();
  await check(2, 18, 16);
  await advance();
  await check(2, 16, 12);
});

test("New scouts arrive in a running fight as one entry, act next once behind the queue, and undo leaves the board as it was", async () => {
  const { gm, player, guard, archer, prep, roster, start, stored, journal, correct, advance, refuse } = await table();
  await prep.add(gm.state.version, [{ templateId: guard, displayName: "Elara", initiative: 10 }, { templateId: guard, initiative: 6 },
    { templateId: guard, initiative: 7, inReserve: true }]);
  await start();
  const peer = await player();
  await gm.send(roster(deploy([2], "actNext")));
  const before = await stored();
  const entries = (await journal()).length;
  const scouts = (actNext: "actor:0" | "actor:2") => ({ templateId: archer, quantity: 2, hidden: true, initiative: "roll" as const,
    group: { kind: "new" as const, name: "Archers" }, actNext });
  // Elara is acting, but the guard already waits behind that turn.
  await refuse(gm, roster({ type: "add", ...scouts("actor:0") }));
  await refuse(gm, roster({ type: "add", ...scouts("actor:2") }, before.version - 1));
  expect(await stored()).toEqual(before);
  await prep.add(before.version, [scouts("actor:2"), { templateId: archer, quantity: 2, inReserve: true }]);
  const added = await stored();
  const { id, memberIds, initiative } = added.roster.groups[0];
  expect(memberIds).toEqual([3, 4]);
  expect(added.entityStates.slice(3).map(row => [row.hidden, row.inReserve, row.initiativeEntered]))
    .toEqual([[true, false, true], [true, false, true], [false, true, false], [false, true, false]]);
  expect(added.roster.schedule.actNext).toEqual(["actor:2", `group:${id}`]);
  expect(currentSlot(added)?.id).toBe("actor:0");
  expect(await journal()).toHaveLength(entries + 1);
  await peer.waitForVersion(added.version);
  expect(peer.state).toEqual(added);
  await advance();
  await advance();
  expect([currentSlot(await stored())?.id, scheduledSuccessor(await stored())?.id]).toEqual([`group:${id}`, "actor:1"]);
  await correct((await stored()).version);
  await correct((await stored()).version - 2);
  await correct(added.version);
  const undone = await stored();
  expect([undone.entityStates, undone.roster.schedule.actNext, undone.roster.groups]).toEqual([before.entityStates, before.roster.schedule.actNext, []]);
  await correct(added.version);
  expect((await stored()).entityStates.map(row => row.initiative).slice(3, 5)).toEqual([initiative, initiative]);
});

test("Ordered deployments activate staged Sleep once, preserve old Unconscious and suspend clocks on parking", async () => {
  const { gm, player, guard, archer, prep, roster, start, stored, correct, advance, refuse } = await table();
  await prep.add(gm.state.version, [
    { templateId: guard, initiative: 10 },
    { templateId: archer, initiative: 8, inReserve: true },
    { templateId: guard, initiative: 7, inReserve: true },
    { templateId: guard, initiative: 5 },
  ]);
  await gm.send({ type: "setConditions", values: { targetId: 3, conditions: [
    { name: "Unconscious", duration: null, startedOnRound: null },
  ] } });
  await gm.send(roster({ type: "park", memberIds: [3] }));
  await gm.send(effect({ type: "apply", source: 1, targets: [{ instanceId: 2 }], preset: { name: "Sleep",
    conditions: [{ name: "unconscious" }], duration: { kind: "nextTurn", anchor: "source", boundary: "end" } } }));
  await start();
  await gm.send([roster(deploy([2])), roster(deploy([3]))]);
  const peer = await player();
  const waiting = await stored();
  expect(peer.state).toEqual(waiting);
  expect(waiting.effects).toMatchObject({ fallenProne: [], applications: [{ recipients: [{ dormant: true }] }] });
  const park = () => roster({ type: "park", memberIds: [1] });
  await asOlderServer(() => gm.send([roster(deploy([1])), park()]));
  const parked = await stored();
  expect(parked.effects!.fallenProne).toEqual([2]);
  expect(parked.effects!.applications[0].recipients[0].dormant).toBeUndefined();
  await correct(parked.version);
  expect((await stored()).effects).toEqual(waiting.effects);
  await correct(parked.version);
  expect((await stored()).effects).toEqual(parked.effects);
  await refuse(gm, removeEntity(1));
  expect(await stored()).toEqual({ ...parked, version: gm.state.version, turnGeneration: gm.state.turnGeneration });
  await gm.send(roster(deploy([1], "actNext")));
  await advance();
  const acting = await stored();
  expect(acting.effects!.applications[0].clock).toMatchObject({ waitingForStart: false, remaining: 1 });
  await asOlderServer(() => gm.send(park()));
  const suspended = await stored();
  expect(currentSlot(suspended)?.memberIds).toEqual([2]);
  expect(suspended.effects).toEqual(acting.effects);
  await gm.send(roster(deploy([1], "actNext")));
  await advance();
  await advance();
  const expired = await stored();
  expect(expired.effects).toMatchObject({ applications: [], fallenProne: [2] });
  await gm.send(removeEntity(1));
  await peer.waitForVersion(gm.state.version);
  expect(peer.state).toEqual(await stored());
});

test.each([
  { acting: 10, waiting: 7, initiative: 18, quantity: 1 },
  { acting: 2, waiting: 1, initiative: "roll", quantity: 2 },
] as const)("A fresh $initiative slot above $acting waits through replay and correction", async ({
  acting, waiting, initiative, quantity,
}) => {
  const { gm, player, guard, archer, prep, start, stored, correct, advance } = await table();
  await prep.add(gm.state.version, [{ templateId: guard, initiative: acting }, { templateId: guard, initiative: waiting }]);
  await start();
  const peer = await player();
  // Even a natural 1 plus the archer's Dexterity modifier beats 2.
  await prep.add(gm.state.version, [{ templateId: archer, initiative, quantity,
    group: quantity > 1 ? { kind: "new", name: "Archers" } : undefined }]);
  const added = await stored();
  const total = added.entityStates[2].initiative;
  expect(total).toBeGreaterThan(acting);
  expect(scheduledSuccessor(added)?.initiative).toBe(waiting);
  await peer.waitForVersion(added.version);
  expect(peer.state).toEqual(added);
  await correct(added.version);
  expect((await stored()).entityStates).toHaveLength(2);
  await correct(added.version);
  const restored = await stored();
  expect(restored.roster).toEqual(added.roster);
  expect(restored.entityStates).toEqual(added.entityStates);
  await advance();
  expect(currentSlot(await stored())?.initiative).toBe(waiting);
  await advance();
  const wrapped = await stored();
  expect([wrapped.currentRound, currentSlot(wrapped)?.initiative]).toEqual([2, total]);
  await peer.waitForVersion(wrapped.version);
  expect(peer.state).toEqual(wrapped);
});

test("Joining the next group preserves its insertion once and joining it after it acts grants no extra turn", async () => {
  const { gm, player, guard, archer, prep, roster, start, stored, correct, advance, refuse } = await table();
  await prep.add(gm.state.version, [
    { templateId: guard, initiative: -1 }, { templateId: guard, initiative: -3 },
    { templateId: archer, initiative: 18, inReserve: true, group: { kind: "new", name: "Archers" } },
  ]);
  await start();
  const peer = await player();
  await gm.send(roster(deploy([2], "actNext")));
  const opening = await stored();
  const forged = { type: "add", templateId: guard, groupId: 1 } as const;
  await refuse(gm, roster(forged));
  expect(await stored()).toEqual(opening);
  const group = { kind: "existing", groupId: opening.roster.groups[0].id } as const;
  await prep.add(gm.state.version, [{ templateId: guard, group }, { templateId: guard, initiative: -2 }]);
  const joined = await stored();
  expect(scheduledSuccessor(joined)?.memberIds).toEqual([2, 3]);
  await peer.waitForVersion(joined.version);
  expect(peer.state).toEqual(joined);
  await correct(joined.version);
  expect((await stored()).roster.schedule).toEqual(opening.roster.schedule);
  await correct(joined.version);
  peer.socket.disconnect();
  await peer.reconnect();
  expect(peer.state).toEqual(await stored());
  expect(rosterState(peer.state).roster).toEqual(joined.roster);
  await advance();
  expect(currentSlot(await stored())?.memberIds).toEqual([2, 3]);
  await advance();
  expect(currentSlot(await stored())?.initiative).toBe(-2);
  await gm.send(roster({ type: "initiative", instanceId: 2, initiative: -2.5 }));
  await prep.add(gm.state.version, [{ templateId: guard, group }]);
  await advance();
  const tail = await stored();
  expect([tail.currentRound, currentSlot(tail)?.initiative]).toEqual([1, -3]);
  await peer.waitForVersion(tail.version);
  expect(peer.state).toEqual(tail);
});

test("Start deals every blank turn after a negative total, keeps a deliberate tie order and records the rule for replay", async () => {
  const { gm, guard, archer, prep, roster, start, stored } = await table();
  const seen: EncounterOperation[] = [];
  gm.socket.on("encounter:operation", (operation: EncounterOperation) => seen.push(operation));
  await prep.add(gm.state.version, [
    { templateId: guard },
    { templateId: guard, initiative: -1 },
    { templateId: archer, initiative: 0 },
    { templateId: archer, initiative: 12 },
    { templateId: guard, initiative: 12 },
  ]);
  // Instances 3 and 4 tie on 12. Put the later one first on purpose. The stored order stays sorted by
  // the numeric total, where a blank counts as 0, so it cannot already place the blank after the −1.
  await gm.send(roster({ type: "order", initiativeOrder: [4, 3, 0, 2, 1] }));
  expect(rosterState(gm.state).initiativeOrder).toEqual([4, 3, 0, 2, 1]);
  await start();
  const board = await stored();
  expect(board.phase).toBe("running");
  // The entered 0 and −1 precede the blank, which would otherwise sort as a zero ahead of −1.
  expect(board.initiativeOrder).toEqual([4, 3, 2, 1, 0]);
  const recorded = seen.flatMap(operation => operation.appliedEvents).filter(event => event.type === "startCombat");
  expect(recorded).toEqual([{ type: "startCombat", values: { blanksLast: true } }]);
});

test("after a blank-last Start a live insertion or tie swap keeps the blank last and the client replays the same board", async () => {
  const { gm, guard, archer, prep, roster, start, stored, refuse } = await table();
  await prep.add(gm.state.version, [
    { templateId: guard },
    { templateId: guard, initiative: -1 },
    { templateId: archer, initiative: 10 },
    { templateId: archer, initiative: 10 },
  ]);
  await start();
  expect((await stored()).initiativeOrder).toEqual([2, 3, 1, 0]);
  expect((await stored()).roster.blanksLast).toBe(true);
  // A turn scored 5 joins between the tie and the negative total, not after it or the blank.
  await prep.add(gm.state.version, [{ templateId: guard, initiative: 5 }]);
  const inserted = await stored();
  expect(inserted.initiativeOrder).toEqual([2, 3, 4, 1, 0]);
  expect(inserted.roster.schedule.remaining).toEqual(["actor:3", "actor:4", "actor:1", "actor:0"]);
  // Swapping the tie is accepted, and moving the blank ahead of −1 in the same order is not.
  await refuse(gm, roster({ type: "order", initiativeOrder: [3, 2, 4, 0, 1] }));
  await gm.send(roster({ type: "order", initiativeOrder: [3, 2, 4, 1, 0] }));
  // Scoring the blank puts it among the entered totals, and clearing a total sends it behind them.
  await gm.send(roster({ type: "initiative", instanceId: 0, initiative: -4 }));
  await gm.send(roster({ type: "initiative", instanceId: 4, initiative: null }));
  const live = await stored();
  expect(live.initiativeOrder).toEqual([3, 2, 1, 0, 4]);
  expect(gm.state).toEqual(live);
});

test.each(["addEntity", "roster", "prep"] as const)("someone new in an emptied fight starts a turn that passes the dead, added through %s", async path => {
  const { gm, guard, archer, prep, roster, start, stored, journal, correct } = await table();
  await prep.add(gm.state.version, [22, 17, 8].map(initiative => ({ templateId: guard, initiative })));
  await start();
  await gm.send(effect({ type: "apply", source: 1, targets: [{ instanceId: 2 }],
    preset: { name: "Mark", duration: { kind: "nextTurn", anchor: "source", boundary: "start" } } }));
  for (const targetId of [1, 2, 0]) await gm.send({ type: "moveToGrave", values: { targetId } });
  const board = async () => {
    const state = await stored();
    return [state.currentRound, currentSlot(state)?.id, state.effects!.applications.map(app => app.snapshot.name)];
  };
  expect(await board()).toEqual([1, undefined, ["Mark"]]);
  if (path === "prep") await prep.add(gm.state.version, [{ templateId: archer, quantity: 2 }]);
  else await gm.send(path === "roster" ? roster({ type: "add", templateId: archer }) : addEntity(archer));
  expect(await board()).toEqual([1, "actor:3", []]);
  expect(gm.state).toEqual(await stored());
  const added = (await journal()).at(-1)!;
  expect(added.appliedEvents.map(event => event.type)).toEqual(
    [...Array(path === "prep" ? 2 : 1).fill(path === "addEntity" ? "addEntity" : "rosterChange"), "effectChange"]);
  await correct(added.version);
  expect(await board()).toEqual([1, undefined, ["Mark"]]);
  await correct(added.version);
  expect(await board()).toEqual([1, "actor:3", []]);
});

test("two rolls added to an emptied fight start one turn, the higher, and the lower still acts this round", async () => {
  const { gm, guard, archer, prep, start, stored, history, correct } = await table();
  await prep.add(gm.state.version, [22, 17].map(initiative => ({ templateId: guard, initiative })));
  await start();
  for (const targetId of [1, 0]) await gm.send({ type: "moveToGrave", values: { targetId } });
  const { turnGeneration } = await stored();
  await prep.add(gm.state.version, [12, 18].map(initiative => ({ templateId: archer, initiative, privateLabel: "Late" })));
  const board = await stored();
  expect([board.currentRound, currentSlot(board)?.id, board.roster.schedule.remaining, board.turnGeneration - turnGeneration])
    .toEqual([1, "actor:3", ["actor:2"], 1]);
  expect(gm.state).toEqual(board);
  const added = (await history()).entries.find(entry => entry.version === gm.state.version)!;
  expect(added.summary).toBe("2 combatants added");
  await correct(added.version);
  expect(currentSlot(await stored())).toBeUndefined();
  await correct(added.version);
  expect((await stored()).roster.schedule).toEqual(board.roster.schedule);
});
