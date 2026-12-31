import { reviewed } from "../../fixtures/lifecycle.js";
import { expect, test } from "vitest";
import type { EncounterHistory } from "shared/DTO/encounterHistory.js";
import type { LibraryEffect } from "shared/DTO/effects/library.js";
import type { PcCondition, PcSheet } from "shared/DTO/pcSheets/types.js";
import type { ApplicationIntent } from "shared/domain/encounters/dnd5e/combat/applicationEvents.js";
import { heldConcentration } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import type { RosterRequest } from "shared/domain/encounters/dnd5e/combat/rosterRequest.js";
import { pendingForTurn } from "shared/domain/encounters/dnd5e/combat/triggers.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import snapshots from "src/api/encounters/dnd5e/dnd5eEncounterSnapshotsModel.js";
import encounterService from "src/api/encounters/encounterService.js";
import actionModel from "src/api/encounters/history/actionModel.js";
import { dnd5ePool } from "src/db.js";
import { addEntity, damage, removeEntity, turnRequest } from "../../fixtures/encounters.js";
import { createCampaign, createGm, createPlayer } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";
import { asOlderServer } from "../../support/olderWithdrawals.js";
import { scriptedEncounterClient } from "../../support/scriptedEncounterClient.js";
import { emitWithAck, startSocketServer } from "../../support/socket.js";

const effect = (values: ApplicationIntent): DnD5eEncounterEvent => ({ type: "effect", values });
const flash = (instanceId: number) => effect({
  type: "apply", source: "manual", targets: [{ instanceId }],
  preset: { name: "Flash", conditions: [{ name: "blinded" }] },
});
const start = { type: "startCombat", values: {} } as const;
const blind = { id: "eyes" as PcCondition["id"], name: "Blinded" };

async function table() {
  const http = createHttpAgent();
  const host = await createGm();
  const one = await createPlayer();
  const two = await createPlayer();
  const campaign = await createCampaign(host.user, { members: [one.user, two.user] });
  const id = await encounterService.insertEncounter("dnd5e", {
    system_id: await encounterService.getSystemId("dnd5e"), campaign_id: campaign.id, name: "Ford", gm_notes: [],
  }, host.user);
  async function create(name: string, role: "pc" | "creature", userIds: number[]) {
    const response = await asToken(http.post("/api/dnd5e/entities"), host.token)
      .send({ data: { name, role, hp: 10 }, placement: { campaignIds: null, hidden: false } }).expect(201);
    const template = (response.body as { entity: DnD5eEntityDetails }).entity.templateId;
    if (userIds.length) await assign(template, userIds);
    return template;
  }
  function assign(template: number, userIds: number[]) {
    return asToken(http.put(`/api/dnd5e/entities/${template}/controllers`), host.token).send({ userIds }).expect(200);
  }
  const scout = await create("Scout", "pc", [one.user.id]);
  const archer = await create("Archer", "creature", [two.user.id]);
  const guard = await create("Guard", "creature", []);
  const server = await startSocketServer();
  const connect = async (token: string) => scriptedEncounterClient(await server.connect("/encounter", token), id, "Table");
  const gm = await connect(host.token);
  await gm.send([addEntity(scout), addEntity(archer), addEntity(guard), addEntity(guard),
    { type: "setHidden", values: { targetId: 3, hidden: true } }]);
  async function players() {
    await gm.send(start);
    return [await connect(one.token), await connect(two.token)] as const;
  }
  const stored = async () => (await snapshots.getSnapshot(id))!;
  const journal = async () => actionModel.listAfter((await actionModel.currentRun(id, dnd5ePool))!, 0, dnd5ePool);
  const roster = (command: RosterRequest): DnD5eEncounterEvent =>
    ({ type: "roster", values: { expectedVersion: gm.state.version, command } });
  async function refuseAt(client: typeof gm, baseVersion: number | undefined, ...requestedEvents: unknown[]) {
    const before = await stored();
    const ack = await emitWithAck(client.socket, "encounter:request", {
      encounterId: id, baseVersion: baseVersion ?? before.version, requestId: crypto.randomUUID(), requestedEvents,
    });
    expect(ack).toMatchObject({ success: false });
    expect(await stored()).toEqual(before);
    return (ack as { error: string }).error;
  }
  const refuse = (client: typeof gm, ...events: unknown[]) => refuseAt(client, undefined, ...events);
  const history = async (token = host.token) =>
    (await asToken(http.get(`/api/dnd5e/encounters/${id}/history`), token).expect(200)).body as EncounterHistory;
  async function correction(version: number, token = host.token): Promise<Extract<DnD5eEncounterEvent, { type: "history" }>> {
    const offer = (await history(token)).entries.find(entry => entry.version === version)?.correction;
    if (!offer?.ok) throw new Error(`Unavailable correction for ${version}: ${offer?.reason}`);
    return { type: "history", values: offer.preview };
  }
  const path = (suffix = "") => `/api/dnd5e/entities/${scout}/pc-sheet${suffix}?campaignId=${campaign.id}`;
  const sheet = async () => (await asToken(http.get(path()), host.token).expect(200)).body as PcSheet;
  const set = async (body: object) => asToken(http.post(path("/commands")), host.token)
    .send({ ...body, expected: (await sheet()).revisions }).expect(200);
  const api = (method: "get" | "post" | "put", suffix: string, body?: object) =>
    asToken(http[method](`/api/dnd5e/effects${suffix}`), host.token).send(body);
  return { api, gm, players, stored, journal, roster, refuse, refuseAt, history, correction, sheet, set, one, scout, assign };
}

test("Independent players stack on one target, reconnect and correct across unrelated actions with current grants", async () => {
  const { gm, players, stored, journal, correction, one, scout, assign, refuse } = await table();
  const [a, b] = await players();
  const opening = a.state.version;
  await Promise.all([a.send(flash(2), opening), b.send(flash(2), opening)]);
  await gm.waitForVersion(opening + 2);
  a.socket.disconnect();
  await a.reconnect();
  const saved = await stored();
  expect(saved).toEqual(a.state);
  expect(saved.effects?.applications).toHaveLength(2);
  expect(saved.entityStates[2].conditions).toEqual([{ name: "blinded", duration: null, startedOnRound: null }]);
  const actions = (await journal()).slice(1);
  expect(actions.map(row => row.appliedEvents.map(e => e.type))).toEqual([["effectChange"], ["effectChange"]]);
  const mine = actions.find(row => row.actorUserId === one.user.id)!;
  await gm.send(flash(1));
  const later = await stored();
  await a.send(await correction(mine.version, one.token));
  const undone = await stored();
  expect(undone.effects?.nextId).toBe(later.effects?.nextId);
  const other = actions.findIndex(row => row !== mine);
  expect(undone.effects?.applications).toEqual([saved.effects!.applications[other], later.effects!.applications[2]]);
  expect(undone.entityStates[2].conditions).toEqual(saved.entityStates[2].conditions);
  await a.send(await correction(mine.version, one.token));
  expect((await stored()).effects).toEqual(later.effects);
  const stale = await correction(mine.version, one.token);
  await assign(scout, []);
  await refuse(a, stale);
  await refuse(a, flash(2));
});

test("Hidden recipients, forged authority, unsupported variants and mixed commands leave no partial action", async () => {
  const { gm, players, stored, history, refuse, journal, one } = await table();
  const [a] = await players();
  const cast = { type: "apply" as const, source: 0, targets: [{ instanceId: 2 }, { instanceId: 3 }],
    preset: { name: "Bind", conditions: [{ name: "restrained" as const }] } };
  const raw = (values: unknown) => ({ type: "effect", values });
  const legacy = { type: "setConditions", values: { targetId: 2, conditions: [] } };
  await refuse(a, legacy);
  await refuse(a, effect({ type: "exhaustion", instanceId: 2, level: 1 }));
  await refuse(a, raw(cast));
  await refuse(a, raw({ ...cast, source: 3, targets: [{ instanceId: 2 }] }));
  await refuse(a, damage(2, 2), flash(2));
  await refuse(gm, raw({ ...cast, targets: [{ instanceId: 2 }, { instanceId: 2 }] }));
  await refuse(gm, raw({ ...cast, source: "unknown" }));
  await refuse(gm, raw({ ...cast, preset: { name: "Fake", conditions: [{ name: "exhaustion" }] } }));
  await refuse(gm, raw({ ...cast, origin: { id: 1, revision: 1 } }));
  await refuse(gm, raw({ ...cast, exhaustion: 6 }));
  await refuse(gm, raw({ type: "preset", effect: { kind: "library", id: 1, revision: 1 }, source: 0, targets: cast.targets }));
  await refuse(gm, raw({ type: "resolve", pendingId: 1, revision: 1, outcome: "success" }));
  await gm.send(effect(cast));
  const saved = await stored();
  const app = saved.effects!.applications[0];
  const base = { revision: app.revision, applicationId: app.id };
  const remove = effect({ type: "remove", ...base });
  await refuse(gm, legacy);
  await refuse(a, remove);
  await refuse(a, effect({ type: "remove", ...base, recipientId: app.recipients[1].id }));
  await refuse(gm, (await journal()).at(-1)!.appliedEvents[0]);
  await a.send(effect({ type: "suppress", ...base, recipientId: app.recipients[0].id, condition: "restrained" }));
  await refuse(gm, remove);
  const edited = await stored();
  expect(edited.entityStates[2].conditions).toEqual([]);
  expect(edited.entityStates[3].conditions).toMatchObject([{ name: "restrained" }]);
  const visible = (await history(one.token)).entries;
  expect(visible.map(e => e.version)).not.toContain(saved.version);
  expect(visible.find(e => e.version === edited.version)?.affected).toMatchObject([{ instanceId: 2 }]);
  expect(await journal()).toHaveLength(3);
  await gm.send({ type: "setHidden", values: { targetId: 0, hidden: true } });
  expect((await history(one.token)).entries.map(e => e.version)).not.toContain(edited.version);
  await gm.send({ type: "setHidden", values: { targetId: 0, hidden: false } });
  await gm.send({ type: "setHidden", values: { targetId: 3, hidden: false } });
  expect((await history(one.token)).entries.map(e => e.version)).not.toContain(saved.version);
});

test("Sheet refresh keeps staged and lasting blindness independent through Start, End and Reset", async () => {
  const { gm, stored, refuse, sheet, set } = await table();
  await gm.send(flash(0));
  await set({ kind: "setConditions", conditions: [blind] });
  await set({ kind: "setExhaustion", level: 2 });
  await gm.send(start);
  const running = await stored();
  expect(running.entityStates[0]).toMatchObject({ exhaustion: 2, conditions: [{ carry: blind }, { name: "blinded" }] });
  expect(running).toEqual(gm.state);
  await refuse(gm, effect({ type: "removeLegacy", id: running.effects!.legacy[0].id }));
  await refuse(gm, { type: "setConditions", values: { targetId: 1, conditions: [
    { name: blind.name, duration: null, startedOnRound: null, carry: blind },
  ] } });
  await refuse(gm, effect({ type: "exhaustion", instanceId: 0, level: 6 }));
  await gm.send(effect({ type: "exhaustion", instanceId: 0, level: 6, confirmed: true }));
  expect((await stored()).entityStates[0]).toMatchObject({ exhaustion: 6, inGrave: false });
  await gm.send(effect({ type: "exhaustion", instanceId: 0, level: 3 }));
  await gm.send(damage(0, 3));
  await gm.send(await reviewed(gm.state.id, "endCombat"));
  expect((await sheet()).vitals).toMatchObject({ currentHp: 7, exhaustion: 3, conditions: [blind] });
  expect((await stored()).effects).toEqual(running.effects);
  await refuse(gm, flash(0));
  await gm.send(await reviewed(gm.state.id, "resetEncounter"));
  const reset = await stored();
  expect(reset.effects).toMatchObject({ applications: [], fallenProne: [], pending: [], manualConcentration: [] });
  expect(reset.entityStates[0]).toMatchObject({ exhaustion: 3, conditions: [{ carry: blind }] });
});

test("A dormant source activates once on deployment and parking ends concentration with reversible consequences", async () => {
  const { gm, stored, roster, correction, refuse } = await table();
  await gm.send(roster({ type: "park", memberIds: [1] }));
  await gm.send(effect({ type: "apply", source: 1, targets: [{ instanceId: 2 }], preset: {
    name: "Sleep", concentration: true, conditions: [{ name: "unconscious" }],
    duration: { kind: "rounds", anchor: "source", count: 3, boundary: "start" },
  } }));
  await gm.send(start);
  const staged = await stored();
  expect(staged.effects?.applications[0].recipients[0].dormant).toBe(true);
  expect(staged.entityStates[2].conditions).toEqual([]);
  await gm.send(roster({ type: "deploy", memberIds: [1], timing: "actNext", hidden: true, initiative: 9 }));
  const live = await stored();
  expect(live.entityStates[1].isConcentrating).toBe(true);
  expect(live.effects?.fallenProne).toEqual([2]);
  expect(live).toEqual(gm.state);
  await refuse(gm, removeEntity(1));
  await asOlderServer(() => gm.send(roster({ type: "park", memberIds: [1] })));
  const parked = await stored();
  expect(parked.effects?.applications).toEqual([]);
  expect(parked.entityStates[2].conditions).toMatchObject([{ name: "prone" }]);
  await gm.send(await correction(parked.version));
  expect((await stored()).effects).toEqual(live.effects);
  const app = live.effects!.applications[0];
  await gm.send(effect({ type: "edit", applicationId: app.id, revision: app.revision, source: 0 }));
  await gm.send(removeEntity(1));
  const surviving = (await stored()).effects!.applications[0];
  expect(surviving).toMatchObject({ source: 0, clock: { ...app.clock, instanceId: 0 } });
});

test("A targeted edit cannot end concentration on a hidden peer and an automatic burial restores all links on undo", async () => {
  const { gm, players, stored, refuse, correction } = await table();
  const [a] = await players();
  await gm.send(effect({ type: "apply", source: 1, targets: [{ instanceId: 1 }, { instanceId: 3 }],
    preset: { name: "Ward", concentration: true } }));
  const app = (await stored()).effects!.applications[0];
  await refuse(a, effect({ type: "recipient", applicationId: app.id, revision: app.revision,
    recipientId: app.recipients[0].id, overrides: { conditions: [{ name: "stunned" }] } }));
  await gm.send({ type: "updateEncounterSettings", values: { patch: { automation: { zeroHpTransfer: "auto" } } } });
  await gm.send(damage(1, 10));
  const buried = await stored();
  expect(buried.entityStates[1].inGrave).toBe(true);
  expect(buried.effects?.applications).toEqual([]);
  await gm.send(await correction(buried.version));
  const restored = await stored();
  expect(restored.effects?.applications).toEqual([app]);
  expect(restored.entityStates[1]).toMatchObject({ currentHp: 10, inGrave: false, isConcentrating: true });
});

const ward = effect({ type: "apply", source: 1, targets: [{ instanceId: 2 }],
  preset: { name: "Ward", concentration: true, conditions: [{ name: "blinded" }] } });
const automatic = { type: "updateEncounterSettings", values: { patch: { automation: { zeroHpTransfer: "auto" } } } } as const;

test("A player can correct a multi-hit burial only while its concentration recipients remain visible", async () => {
  const { gm, players, stored, correction, one, history, refuse, scout, assign } = await table();
  await gm.send(automatic);
  const [a] = await players();
  await gm.send(ward);
  const before = await stored();
  await a.send([damage(1, 10), damage(0, 2)], before.version - 1);
  const hit = await stored();
  expect(hit.entityStates[1].inGrave).toBe(true);
  expect(hit.effects?.applications).toEqual([]);
  await a.send(await correction(hit.version, one.token));
  expect((await stored()).entityStates).toEqual(before.entityStates);
  const redo = await correction(hit.version, one.token);
  await assign(scout, []);
  await refuse(a, redo);
  await assign(scout, [one.user.id]);
  await a.send(await correction(hit.version, one.token));
  expect((await stored()).entityStates).toEqual(hit.entityStates);
  const saved = await correction(hit.version, one.token);
  await gm.send({ type: "setHidden", values: { targetId: 2, hidden: true } });
  expect((await history(one.token)).entries.map(row => row.version)).not.toContain(hit.version);
  await refuse(a, { type: "history", values: { ...saved.values, version: (await stored()).version } });
});

test.each(["burial", "parking"])("Ending concentration cannot be undone across an empty %s", async placement => {
  const { gm, stored, correction, history, roster, refuse } = await table();
  await gm.send(automatic);
  await gm.send(start);
  await gm.send(ward);
  await gm.send(effect({ type: "endConcentration", instanceId: 1 }));
  const end = (await stored()).version;
  const saved = await correction(end);
  await (placement === "burial" ? gm.send(damage(1, 10)) : asOlderServer(() => gm.send(roster({ type: "park", memberIds: [1] }))));
  const after = await stored();
  expect(after.entityStates[1].isConcentrating).toBe(false);
  await refuse(gm, { type: "history", values: { ...saved.values, version: after.version } });
  expect((await history()).entries.find(row => row.version === end)?.correction).toMatchObject({
    ok: false, reason: "dependency",
  });
  await gm.send(await correction(after.version));
  await gm.send(await correction(end));
  expect((await stored()).entityStates[1].isConcentrating).toBe(true);
  expect((await history()).entries.find(row => row.version === after.version)?.correction).toMatchObject({
    ok: false, reason: "dependency",
  });
});

test.each([1, 2])("Deploying member %i would have activated a removed dormant link", async instanceId => {
  const { gm, stored, history, roster } = await table();
  await gm.send(roster({ type: "park", memberIds: [instanceId] }));
  await gm.send(effect({ type: "apply", source: 1, targets: [{ instanceId: 2 }], preset: { name: "Fog" } }));
  await gm.send(start);
  const app = (await stored()).effects!.applications[0];
  expect(app.recipients[0].dormant).toBe(true);
  await gm.send(effect({ type: "remove", applicationId: app.id, revision: app.revision }));
  const removal = (await stored()).version;
  await gm.send(roster({ type: "deploy", memberIds: [instanceId], timing: "actNext", hidden: false, initiative: 9 }));
  expect((await history()).entries.find(row => row.version === removal)?.correction).toMatchObject({
    ok: false, reason: "dependency",
  });
});

test("Reusing an application revision after undo cannot authorize an edit from an older board", async () => {
  const { gm, players, stored, correction, refuseAt, refuse } = await table();
  const [a] = await players();
  await gm.send(flash(2));
  const first = (await stored()).effects!.applications[0];
  const edit = (source: number) => effect({ type: "edit", applicationId: first.id, revision: first.revision, source });
  await gm.send(edit(0));
  const old = await stored();
  const app = old.effects!.applications[0];
  const guard = { applicationId: app.id, revision: app.revision };
  await gm.send(await correction(old.version));
  expect((await stored()).effects!.applications[0]).toEqual(first);
  await gm.send(await correction(old.version));
  expect((await stored()).effects!.applications[0]).toEqual(app);
  await gm.send(await correction(old.version));
  await gm.send(edit(1));
  expect((await stored()).effects!.applications[0]).toEqual({ ...app, source: 1 });
  const remove = effect({ type: "remove", ...guard });
  const recipientId = app.recipients[0].id;
  await refuseAt(a, old.version, remove);
  await refuseAt(a, old.version, effect({ type: "edit", ...guard, source: 0 }));
  await refuseAt(a, old.version, effect({ type: "recipient", ...guard, recipientId, overrides: { concentration: true } }));
  await refuseAt(a, old.version, effect({ type: "suppress", ...guard, recipientId, condition: "blinded" }));
  await refuse(a, edit(0));
  await a.send(remove, (await stored()).version);
  expect((await stored()).effects!.applications).toEqual([]);
});

test("Separate source edits on one recipient can be undone and redone independently", async () => {
  const { gm, stored, correction } = await table();
  await gm.send(start);
  await gm.send(flash(2));
  await gm.send(flash(2));
  const [first, second] = (await stored()).effects!.applications;
  await gm.send(effect({ type: "edit", applicationId: first.id, revision: first.revision, source: 0 }));
  const edit = (await stored()).version;
  await gm.send(effect({ type: "edit", applicationId: second.id, revision: second.revision, source: 1 }));
  const both = (await stored()).effects!;
  await gm.send(await correction(edit));
  expect((await stored()).effects!.applications).toEqual([first, both.applications[1]]);
  await gm.send(await correction(edit));
  expect((await stored()).effects).toEqual(both);

  // Each removal loses a link to the same member. Only removing that member
  // should prevent us from restoring one of the two applications.
  for (const app of both.applications) {
    await gm.send(effect({ type: "remove", applicationId: app.id, revision: app.revision }));
  }
  const firstRemoval = (await stored()).version - 1;
  await gm.send(await correction(firstRemoval));
  expect((await stored()).effects!.applications).toEqual([both.applications[0]]);
  await gm.send(await correction(firstRemoval));
  expect((await stored()).effects!.applications).toEqual([]);
});

test.each([1, 2, 3])("Removing former source, recipient or anchor %i blocks restoring the link", async id => {
  const { gm, stored, history } = await table();
  await gm.send(start);
  await gm.send(effect({ type: "apply", source: 1, targets: [{ instanceId: 2 }], preset: {
    name: "Fog", duration: { kind: "rounds", anchor: { instanceId: 3 }, count: 3, boundary: "start" },
  } }));
  const app = (await stored()).effects!.applications[0];
  await gm.send(effect({ type: "remove", applicationId: app.id, revision: app.revision }));
  const removal = (await stored()).version;
  await gm.send(removeEntity(id));
  expect((await history()).entries.find(row => row.version === removal)?.correction).toMatchObject({
    ok: false, reason: "dependency",
  });
});

test("A preset's endings survive an API read and save, then release every target when the source is buried", async () => {
  const { api, gm, stored, correction } = await table();
  const preset = { name: "Coil", conditions: [{ name: "grappled" }, { name: "restrained", dependsOn: "grappled" }],
    endsWhen: ["sourceDead", "sourceIncapacitated"] } as const;
  await api("post", "", { ...preset, endsWhen: ["sourceParked"] }).expect(400);
  const created = (await api("post", "", preset).expect(201)).body as LibraryEffect;
  await api("put", `/${created.id}`, { revision: 1, patch: { name: "Crush" } }).expect(200);
  const saved = (await api("get", `/${created.id}`).expect(200)).body as LibraryEffect;
  expect(saved).toMatchObject({ revision: 2, preset: { ...preset, name: "Crush" } });
  await gm.send(start);
  await gm.send(effect({ type: "preset", effect: { kind: "library", id: saved.id, revision: 2 }, source: 2,
    targets: [{ instanceId: 0 }, { instanceId: 1 }] }));
  const held = await stored();
  expect(held.effects!.applications[0].snapshot.endsWhen).toEqual(preset.endsWhen);
  await gm.send({ type: "moveToGrave", values: { targetId: 2 } });
  const buried = await stored();
  expect(buried.effects!.applications).toEqual([]);
  expect(buried.entityStates[0].conditions).toEqual([]);
  await gm.send(await correction(buried.version));
  expect((await stored()).effects).toEqual(held.effects);
});

const concentrate = (name: string, targets: number[], extra: object = {}) => ({
  type: "apply" as const, source: 1, preset: { name, concentration: true },
  targets: targets.map(instanceId => ({ instanceId })), ...extra,
}) satisfies ApplicationIntent;

/** A caster holding Hold on three targets, and the replacement a player chose while looking at it. */
async function heldBoard() {
  const fixture = await table();
  const { gm, players, stored } = fixture;
  await gm.send({ type: "setHidden", values: { targetId: 3, hidden: false } });
  const [a] = await players();
  await gm.send(effect(concentrate("Hold", [0, 2, 3])));
  const opening = await stored();
  await a.waitForVersion(opening.version);
  const replace = effect(concentrate("Ward", [0], {
    concentration: "replace", replaces: heldConcentration(opening.effects!, 1),
  }));
  return { ...fixture, a, opening, replace, hold: opening.effects!.applications[0] };
}
const names = (state: { effects?: { applications: { snapshot: { name: string } }[] } }) =>
  state.effects!.applications.map(app => app.snapshot.name);

test("A replacement chosen for one concentration cannot end another that took its place in between", async () => {
  const { gm, a, stored, journal, refuseAt, opening, replace } = await heldBoard();
  await gm.send(effect(concentrate("Fog", [2, 3], { concentration: "replace" })));
  const swapped = await stored();
  expect(names(swapped)).toEqual(["Fog"]);
  const actions = (await journal()).length;
  expect(await refuseAt(a, opening.version, replace)).toBe("Concentration changed. Choose again.");
  expect(await refuseAt(a, swapped.version, replace)).toBe("Concentration changed. Choose again.");
  expect(await journal()).toHaveLength(actions);
});

test.each(["a target was removed", "the caster stopped concentrating"])("A replacement is refused when %s", async change => {
  const { gm, a, refuseAt, opening, replace, hold } = await heldBoard();
  await gm.send(effect(change === "a target was removed"
    ? { type: "remove", applicationId: hold.id, revision: hold.revision, recipientId: hold.recipients[2].id }
    : { type: "endConcentration", instanceId: 1 }));
  expect(await refuseAt(a, opening.version, replace)).toBe("Concentration changed. Choose again.");
});

test("A replacement from an older board ends exactly the concentration it names, whatever revision it has now", async () => {
  const { gm, a, stored, correction, opening, replace, hold } = await heldBoard();
  await gm.send(effect(concentrate("Vigil", [2], { source: 2 })));
  const edit = (reference: string) => effect({ type: "edit", applicationId: hold.id, revision: hold.revision, overrides: { reference } });
  await gm.send(edit("one"));
  await gm.send(await correction((await stored()).version));
  await gm.send(edit("two"));
  await gm.send(damage(2, 1));
  await a.send(replace, opening.version);
  expect(names(await stored())).toEqual(["Vigil", "Ward"]);
});

test("A replacement that names nothing keeps the exact version rule, and a malformed one is refused", async () => {
  const { gm, a, stored, refuse, refuseAt, opening, replace } = await heldBoard();
  const values = replace.values as ReturnType<typeof concentrate>;
  const old = effect(concentrate("Ward", [0], { concentration: "replace" }));
  await gm.send(damage(2, 1));
  expect(await refuseAt(a, opening.version, old)).toBe("Review the current effect before replacing or ending it");
  for (const extra of [{ concentration: "without" }, { replaces: {} }, { replaces: { source: 1, manual: false, applications: [{ id: 1 }] } },
    { replaces: { manual: false, applications: [] } }]) {
    await refuse(a, { type: "effect", values: { ...values, ...extra } });
  }
  await a.send(old, (await stored()).version);
  expect(names(await stored())).toEqual(["Ward"]);
});

test("A replacement is refused when an effect bound to the concentration was added after it was chosen", async () => {
  const { gm, a, stored, refuseAt, opening, replace } = await heldBoard();
  await gm.send(effect({ type: "apply", source: 1, targets: [{ instanceId: 2 }],
    preset: { name: "Trapped", endsWhen: ["sourceConcentrationEnds"] } }));
  const trapped = await stored();
  expect(await refuseAt(a, opening.version, replace)).toBe("Concentration changed. Choose again.");
  await a.send(effect(concentrate("Ward", [0], { concentration: "replace", replaces: heldConcentration(trapped.effects!, 1) })), opening.version);
  expect(names(await stored())).toEqual(["Ward"]);
});

test("An edit's replacement is refused when the effect now belongs to another source than the one chosen", async () => {
  const { gm, stored, refuse } = await heldBoard();
  await gm.send(flash(2));
  const mark = (await stored()).effects!.applications[1];
  const edit = (source: number) => effect({ type: "edit", applicationId: mark.id, revision: mark.revision, overrides: { concentration: true },
    concentration: "replace", replaces: { source, manual: false, applications: [] } });
  expect(await refuse(gm, edit(0))).toBe("Concentration changed. Choose again.");
});

/** Two effects frighten the first Guard. A concentration holds one of them, on the Scout and the second Guard too. */
async function twoCauses() {
  const fixture = await table();
  const { gm, stored } = fixture;
  await gm.send(start);
  const frighten = (name: string, source: number, targets: number[], more: object = {}) => effect({ type: "apply", source,
    targets: targets.map(instanceId => ({ instanceId })), preset: { name, conditions: [{ name: "frightened" }], ...more } });
  await gm.send(frighten("Dread gaze", 1, [0, 2, 3], { concentration: true }));
  await gm.send(frighten("War cry", 0, [2]));
  await gm.send(effect({ type: "apply", source: 1, targets: [{ instanceId: 0 }], preset: { name: "Trapped", endsWhen: ["sourceConcentrationEnds"] } }));
  const [gaze, cry, trapped] = (await stored()).effects!.applications;
  const on = async (instanceId: number) => (await stored()).effects!.applications
    .filter(app => app.recipients.some(r => r.instanceId === instanceId)).map(app => app.snapshot.name);
  const frightened = async (instanceId: number) => (await stored()).entityStates[instanceId].conditions?.some(c => c.name.toLowerCase() === "frightened");
  const guard = { applicationId: gaze.id, revision: gaze.revision };
  return { ...fixture, gaze, cry, trapped, guard, on, frightened, here: gaze.recipients[1].id };
}

test("Ending or stopping one of two causes leaves the other, and comes back and goes again around another action", async () => {
  const { gm, stored, correction, guard, here, on, frightened, gaze, refuseAt } = await twoCauses();
  const old = (await stored()).version;
  await gm.send(effect({ type: "remove", ...guard, recipientId: here }));
  const ended = (await stored()).version;
  expect([await on(0), await on(2), await on(3)]).toEqual([["Dread gaze", "Trapped"], ["War cry"], ["Dread gaze"]]);
  expect(await frightened(2)).toBe(true);
  // A question that was asked of the older board cannot end it for everyone now.
  await refuseAt(gm, old, effect({ type: "remove", ...guard }));

  await gm.send(await correction(ended));
  expect(await on(2)).toEqual(["Dread gaze", "War cry"]);
  await gm.send(damage(2, 3));
  await gm.send(await correction(ended));
  expect([await on(2), await frightened(2)]).toEqual([["War cry"], true]);
  await gm.send(await correction(ended));
  const back = (await stored()).effects!.applications[0];
  expect(back.recipients).toEqual(gaze.recipients);

  // The same around one condition of an effect that goes on.
  await gm.send(effect({ type: "suppress", applicationId: back.id, revision: back.revision, recipientId: here, condition: "frightened" }));
  const stopped = (await stored()).version;
  const suppress = async () => (await stored()).effects!.applications[0].recipients[1].overrides.suppress ?? [];
  expect([await suppress(), await frightened(2)]).toEqual([["frightened"], true]);
  await gm.send(await correction(stopped));
  await gm.send(damage(2, 1));
  expect(await suppress()).toEqual([]);
  await gm.send(await correction(stopped));
  expect(await suppress()).toEqual(["frightened"]);
});

test("An end for everyone takes the concentration and what hangs on it, and brings all of it back around another action", async () => {
  const { gm, stored, correction, guard, gaze, cry, trapped } = await twoCauses();
  const whole = (await stored()).effects!.applications;
  await gm.send(effect({ type: "remove", ...guard }));
  const ended = (await stored()).version;
  expect(names(await stored())).toEqual(["War cry"]);
  expect((await stored()).entityStates[1].isConcentrating).toBe(false);
  await gm.send(await correction(ended));
  expect((await stored()).effects!.applications).toEqual(whole);
  expect((await stored()).entityStates[1].isConcentrating).toBe(true);
  await gm.send(damage(2, 2));
  await gm.send(await correction(ended));
  expect((await stored()).effects!.applications).toEqual([cry]);
  await gm.send(await correction(ended));
  expect((await stored()).effects!.applications).toEqual([gaze, cry, trapped]);
});

test("A timing edit keeps the order of the saves, and is no longer undone alone once a turn used its clock", async () => {
  const { gm, stored, history, correction, one } = await table();
  await gm.send(start);
  const save = (ability: "wis" | "con") => ({ ability, dc: 12, anchor: "target" as const, boundary: "start" as const, onSuccess: "endRecipient" as const, onFailure: "continue" as const });
  const clock = (count: number) => ({ kind: "rounds" as const, count, anchor: "target" as const, boundary: "end" as const });
  await gm.send(effect({ type: "apply", source: "manual", targets: [0, 1, 2, 3].map(instanceId => ({ instanceId })), preset: { name: "Venom", duration: clock(5),
    saves: [{ ...save("wis"), dc: { kind: "fixed", value: 12 } }, { ...save("con"), dc: { kind: "fixed", value: 12 } }] } }));
  const app = (await stored()).effects!.applications[0];
  const edit = effect({ type: "edit", applicationId: app.id, revision: app.revision, overrides: { duration: clock(3) } });
  await gm.send(edit);
  const edited = await stored();
  expect(edited.effects!.applications[0].snapshot.saves).toEqual(app.snapshot.saves);
  // Alone it goes back and forth.
  await gm.send(await correction(edited.version));
  expect((await stored()).effects!.applications[0]).toEqual(app);
  await gm.send(await correction(edited.version));
  expect((await stored()).effects!.applications[0]).toEqual(edited.effects!.applications[0]);

  await gm.send(turnRequest(await stored(), (await history()).runId, [{ controllerUserIds: [one.user.id], controllerRevision: 1 }]));
  expect((await history()).entries.find(entry => entry.version === edited.version)?.correction).toMatchObject({ ok: false });
});

test("1584 · Damage and a manual effect are two actions, so the damage goes back while the effect stays", async () => {
  const { gm, stored, correction } = await table();
  await gm.send(start);
  await gm.send(damage(2, 4));
  const hit = (await stored()).version;
  await gm.send(flash(2));
  const { effects } = await stored();
  await gm.send(await correction(hit));
  expect((await stored()).entityStates[2].currentHp).toBe(10);
  expect((await stored()).effects).toEqual(effects);
  await gm.send(await correction(hit));
  expect((await stored()).entityStates[2].currentHp).toBe(6);
  expect((await stored()).effects).toEqual(effects);
});

test("1584 · Damage that ended the caster's concentration cannot go back alone once the caster holds another effect", async () => {
  const { gm, stored, history } = await table();
  await gm.send(start);
  await gm.send(effect(concentrate("Hold", [2])));
  await gm.send(damage(1, 10));
  const hit = (await stored()).version;
  expect(names(await stored())).toEqual([]);
  await gm.send({ type: "heal", values: { targetId: 1, amount: 5 } } as unknown as DnD5eEncounterEvent);
  await gm.send(effect(concentrate("Ward", [2])));
  expect((await history()).entries.find(entry => entry.version === hit)?.correction).toMatchObject({ ok: false });
  expect(names(await stored())).toEqual(["Ward"]);
});

test("An advance goes back with every save it settled and put off, and goes again as recorded around another action", async () => {
  const { gm, stored, correction, one } = await table();
  const save = { ability: "wis", dc: { kind: "fixed", value: 14 }, anchor: "source", boundary: "end", onSuccess: "endRecipient", onFailure: "continue" } as const;
  await gm.send(start);
  await gm.send(effect({ type: "apply", source: 0, targets: [1, 2, 3].map(instanceId => ({ instanceId })),
    preset: { name: "Roar", conditions: [{ name: "frightened" }], saves: [save, save] } }));
  const before = await stored();
  const due = pendingForTurn(rosterState(before));
  expect(due.map(p => [p.instanceId, p.saveIndex])).toEqual([1, 2, 3].flatMap(id => [[id, 0], [id, 1]]));
  const run = (await actionModel.currentRun(gm.state.id, dnd5ePool))!;
  const { values } = turnRequest(gm.state, run.runId, [{ controllerUserIds: [one.user.id], controllerRevision: 1 }]);
  await gm.send({ type: "advanceTurn", values: { ...values, pendingIds: due.map(p => String(p.id)), defer: true,
    resolutions: [{ pendingId: due[0].id, revision: 1, outcome: "success" }, { pendingId: due[2].id, revision: 1, outcome: "failure" }] } });
  const advanced = await stored();
  // Each check that was not settled waits once. The pass took the other check of that target with it.
  const waiting = advanced.effects!.pending.map(p => [p.instanceId, p.saveIndex, p.status]);
  expect(waiting).toEqual([[2, 1, "deferred"], [3, 0, "deferred"], [3, 1, "deferred"]]);
  await gm.send(await correction(advanced.version));
  expect((await stored()).effects!.pending).toEqual([]);
  expect((await stored()).effects!.applications).toEqual(before.effects!.applications);
  await gm.send(damage(2, 1));
  await gm.send(await correction(advanced.version));
  expect((await stored()).effects).toEqual(advanced.effects);
  expect((await stored()).entityStates[2].currentHp).toBe(9);
});
