import { expect, test } from "vitest";
import type { EncounterHistory } from "shared/DTO/encounterHistory.js";
import type { EffectSave } from "shared/DTO/effects/types.js";
import type { ApplicationIntent, SaveResolution } from "shared/domain/encounters/dnd5e/combat/applicationEvents.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { pendingForTurn } from "shared/domain/encounters/dnd5e/combat/triggers.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import type { DnD5eEncounterEvent, TurnAdvance } from "shared/domain/encounters/dnd5e/events/types.js";
import snapshots from "src/api/encounters/dnd5e/dnd5eEncounterSnapshotsModel.js";
import encounterService from "src/api/encounters/encounterService.js";
import actionModel from "src/api/encounters/history/actionModel.js";
import { dnd5ePool } from "src/db.js";
import { addEntity, damage, encounterRequest, turnRequest } from "../../fixtures/encounters.js";
import { createCampaign, createGm, createPlayer } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";
import { scriptedEncounterClient } from "../../support/scriptedEncounterClient.js";
import { emitWithAck, startSocketServer } from "../../support/socket.js";

const effect = (values: ApplicationIntent): DnD5eEncounterEvent => ({ type: "effect", values });
const save: EffectSave = { ability: "wis", dc: { kind: "fixed", value: 14 },
  boundary: "end", anchor: "target", onSuccess: "endRecipient", onFailure: "continue" };
const choice = ({ id, revision }: { id: number; revision: number }, outcome: SaveResolution["outcome"]): SaveResolution =>
  ({ pendingId: id, revision, outcome });

async function fight() {
  const host = await createGm();
  const user = await createPlayer();
  const campaign = await createCampaign(host.user, { members: [user.user] });
  const id = await encounterService.insertEncounter("dnd5e", {
    system_id: await encounterService.getSystemId("dnd5e"), campaign_id: campaign.id, name: "Road", gm_notes: [],
  }, host.user);
  const http = createHttpAgent();
  const create = async (name: string) => {
    const response = await asToken(http.post("/api/dnd5e/entities"), host.token)
      .send({ data: { name, role: "creature", hp: 10 }, placement: { campaignIds: null, hidden: false } }).expect(201);
    return (response.body as { entity: DnD5eEntityDetails }).entity.templateId;
  };
  const scout = await create("Scout");
  const guard = await create("Guard");
  const control = (userIds: number[]) => asToken(http.put(`/api/dnd5e/entities/${scout}/controllers`), host.token)
    .send({ userIds }).expect(200);
  await control([user.user.id]);
  const server = await startSocketServer();
  const join = async (token: string) => scriptedEncounterClient(await server.connect("/encounter", token), id, "Road");
  const gm = await join(host.token);
  await gm.send([addEntity(scout), addEntity(scout), addEntity(guard)]);
  await gm.send({ type: "roster", values: { expectedVersion: gm.state.version,
    command: { type: "group", name: "Patrol", rollerId: 0, memberIds: [0, 1] } } });
  const start = () => gm.send({ type: "startCombat", values: {} });
  const player = async () => join(user.token);
  const stored = async () => (await snapshots.getSnapshot(id))!;
  const run = async () => (await actionModel.currentRun(id, dnd5ePool))!;
  const journal = async () => actionModel.listAfter(await run(), 0, dnd5ePool);
  const due = () => pendingForTurn(rosterState(gm.state));
  async function advance(changes: Partial<TurnAdvance> = {}): Promise<DnD5eEncounterEvent> {
    const controllers = gm.state.currentTurn === 0
      ? [0, 1].map(() => ({ controllerUserIds: [user.user.id], controllerRevision: 1 }))
      : [{ controllerUserIds: [], controllerRevision: 0 }];
    const { values } = turnRequest(gm.state, (await run()).runId, controllers);
    return { type: "advanceTurn", values: { ...values, pendingIds: due().map(p => String(p.id)), ...changes } };
  }
  const submit = (client: typeof gm, event: DnD5eEncounterEvent, baseVersion = gm.state.version) =>
    emitWithAck(client.socket, "encounter:request", encounterRequest([event], { encounterId: id, baseVersion }));
  async function reject(client: typeof gm, event: DnD5eEncounterEvent, base?: number) {
    const before = await stored();
    const history = await journal();
    expect(await submit(client, event, base)).toMatchObject({ success: false });
    expect(await stored()).toEqual(before);
    expect(await journal()).toEqual(history);
  }
  async function correction(version: number, token = host.token): Promise<DnD5eEncounterEvent> {
    const history = (await asToken(http.get(`/api/dnd5e/encounters/${id}/history`), token).expect(200)).body as EncounterHistory;
    const offer = history.entries.find(e => e.version === version)?.correction;
    if (!offer?.ok) throw new Error(`No correction for ${version}: ${offer?.reason}`);
    return { type: "history", values: offer.preview };
  }
  return { gm, player, user, start, stored, journal, due, advance, submit, reject, correction, control };
}

test("each hit counts through temporary HP, one controlling player wins a race and overkill removes pending links", async () => {
  const { gm, player, start, stored, journal, submit, reject, correction } = await fight();
  await start();
  await gm.send(effect({ type: "apply", source: 0, targets: [{ instanceId: 1 }], preset: { name: "Ward", concentration: true } }));
  await gm.send({ type: "setTempHp", values: { targetId: 0, tempHp: 27 } });
  await gm.send(damage(0, 25));
  await gm.send(damage(0, 3));
  const hit = await stored();
  expect(hit.entityStates[0]).toMatchObject({ tempHp: 0, currentHp: 9 });
  const checks = hit.effects!.pending;
  expect(checks.map(p => p.save.dc)).toEqual([12, 10]);
  const member = await player();
  expect(member.state).toEqual(hit);
  const result = effect({ type: "resolve", ...choice(checks[0], "success") });
  const race = await Promise.all([submit(gm, result), submit(member, result)]);
  expect(race).toEqual(expect.arrayContaining([{ success: true }, expect.objectContaining({ success: false })]));
  await gm.waitForVersion(hit.version + 1);
  expect((await stored()).effects!.pending).toEqual([checks[1]]);
  await reject(gm, result);
  const override = effect({ type: "resolve", outcome: "override", pendingId: checks[1].id,
    revision: checks[1].revision, ability: "con", dc: 15 });
  await gm.send(override);
  const revised = (await stored()).effects!.pending[0];
  expect(revised).toMatchObject({ id: checks[1].id, revision: 2, save: { dc: 15 } });
  await reject(gm, effect({ type: "resolve", ...choice(checks[1], "failure") }));
  await gm.send(damage(0, 100));
  const down = await stored();
  expect(down.entityStates[0]).toMatchObject({ inGrave: false, currentHp: 0, isConcentrating: false });
  expect(down.effects).toMatchObject({ pending: [], applications: [] });
  expect((await journal()).at(-1)?.appliedEvents.map(e => e.type)).toEqual(["damage", "effectChange"]);
  await gm.send(await correction(down.version));
  expect((await stored()).effects!.pending).toEqual([revised]);
});

test("full end choices, expiry and incoming saves share one turn, including correction and a new occurrence", async () => {
  const { gm, start, player, user, advance, due, stored, reject, correction, journal } = await fight();
  await gm.send(effect({ type: "apply", source: "manual", targets: [{ instanceId: 0 }, { instanceId: 1 }],
    preset: { name: "Binding", saves: [save] } }));
  await gm.send(effect({ type: "apply", source: "manual", targets: [{ instanceId: 2 }],
    preset: { name: "Warning", saves: [{ ...save, boundary: "start" }] } }));
  await gm.send(effect({ type: "apply", source: 2, targets: [{ instanceId: 1 }], preset: { name: "Brief",
    duration: { kind: "nextTurn", boundary: "start", anchor: "source" } } }));
  await start();
  const member = await player();
  const [first, second] = due();
  expect(due()).toEqual([first, second]);
  expect((await stored()).effects!.pending).toEqual([]);
  const success = choice(first, "success");
  await reject(gm, await advance({ pendingIds: [String(first.id)], defer: true }));
  await reject(gm, await advance({ resolutions: [success] }));
  await reject(gm, await advance({ defer: true, resolutions: [success, success] }));
  await reject(gm, await advance({ defer: true, resolutions: [{ ...success, revision: 3 }] }));
  const end = await advance({ resolutions: [success], defer: true });
  await reject(gm, end, gm.state.version - 1);
  await member.send(end);
  const moved = await stored();
  await gm.waitForVersion(moved.version);
  expect(moved.effects!.applications.map(a => a.snapshot.name)).toEqual(["Binding", "Warning"]);
  expect(moved.effects!.pending).toMatchObject([{ id: second.id, status: "deferred" }, { instanceId: 2, status: "due" }]);
  expect((await journal()).at(-1)?.appliedEvents.map(e => e.type)).toEqual(["nextTurn", "effectChange"]);
  await member.send(await correction(moved.version, user.token));
  await gm.waitForVersion(moved.version + 1);
  expect(gm.state.turnGeneration).toBeGreaterThan(moved.turnGeneration!);
  expect(gm.state.effects!.pending).toEqual([]);
  await reject(member, end);
  expect(due()[0].id).toBeGreaterThan(moved.effects!.pending[1].id);
  await member.send(await correction(moved.version, user.token));
  await gm.waitForVersion(moved.version + 2);
  expect((await stored()).effects).toEqual(moved.effects);
  await gm.send(await advance({ defer: true }));
  expect((await stored()).currentRound).toBe(2);
  await gm.send(await advance({ defer: true }));
  const missed = (await stored()).effects!.pending.filter(p => p.instanceId === 1);
  expect(missed).toHaveLength(2);
  await gm.send(effect({ type: "resolve", ...choice(missed[0], "success") }));
  expect((await stored()).effects!.pending.some(p => p.instanceId === 1)).toBe(false);
});

test("a player cannot resolve another actor or remove hidden peers, and a stale defer loses to a grouped result", async () => {
  const { gm, start, player, advance, due, stored, reject, correction } = await fight();
  await gm.send(effect({ type: "apply", source: "manual", targets: [{ instanceId: 0 }, { instanceId: 2 }],
    preset: { name: "Net", saves: [{ ...save, boundary: "start", anchor: { instanceId: 0 }, onSuccess: "endApplication" }] } }));
  await start();
  const member = await player();
  const [mine, other] = due();
  const choices = [choice(mine, "failure"), choice(other, "dismiss")];
  await reject(member, await advance({ resolutions: choices }));
  await reject(member, effect({ type: "resolve", resolutions: choices }));
  await gm.send({ type: "setHidden", values: { targetId: 2, hidden: true } });
  await reject(member, effect({ type: "resolve", ...choice(mine, "success") }));
  const defer = await advance({ defer: true });
  await gm.send(effect({ type: "resolve", resolutions: choices }));
  const cleared = await stored();
  expect(cleared.effects!.pending).toEqual([]);
  await reject(gm, defer);
  await gm.send(await correction(cleared.version));
  expect((await stored()).effects!.pending).toEqual([mine, other]);
});

test("the same end after a rewind allocates a new occurrence and an old result cannot settle it", async () => {
  const { gm, start, advance, due, stored, reject, journal } = await fight();
  await start();
  await gm.send(effect({ type: "apply", source: "manual", targets: [{ instanceId: 0 }],
    preset: { name: "Binding", saves: [save] } }));
  const [original] = due();
  await gm.send(await advance({ defer: true }));
  const first = (await journal()).at(-1)!;
  await gm.send(damage(2, 1));
  const hit = (await journal()).at(-1)!;
  await gm.send({ type: "history", values: {
    encounterId: first.encounterId, version: hit.version, runId: first.runId, kind: "rewind",
    anchorOperationId: first.operationId, targets: [first, hit].map(row => ({
      operationId: row.operationId, expectedLastReversalId: null,
    })),
  } });
  const [fresh] = due();
  expect(fresh.occurrenceId).toBeGreaterThan(original.id);
  expect((await stored()).effects!.pending).toEqual([]);
  await reject(gm, await advance({ resolutions: [choice(original, "success")] }));
  await gm.send(await advance({ resolutions: [choice(fresh, "success")] }));
  expect((await stored()).effects).toMatchObject({ applications: [], pending: [] });
});
