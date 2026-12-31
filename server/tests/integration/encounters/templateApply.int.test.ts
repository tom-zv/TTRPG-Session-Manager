import { expect, test } from "vitest";
import { publicIdentities } from "shared/domain/encounters/dnd5e/publicIdentity.js";
import type { CompositionDefinition, CompositionMember, EncounterComposition, StartingEffect } from "shared/DTO/encounterLibrary.js";
import type { EncounterHistory } from "shared/DTO/encounterHistory.js";
import { localEffectCandidate, type LibraryEffect } from "shared/DTO/effects/library.js";
import { recipientEffect } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import type { RosterRequest, SaveRosterSelection } from "shared/domain/encounters/dnd5e/combat/rosterRequest.js";
import { leaveOut, type OmissionAnswer } from "shared/domain/encounters/dnd5e/combat/composition.js";
import { linkedReserve, playVersion, scheduleOf } from "shared/domain/encounters/dnd5e/combat/encounterSchedule.js";
import type { SlotId } from "shared/domain/encounters/dnd5e/combat/rosterTypes.js";
import { currentSlot, scheduledSuccessor } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import snapshots from "src/api/encounters/dnd5e/dnd5eEncounterSnapshotsModel.js";
import actionModel from "src/api/encounters/history/actionModel.js";
import { insertComposition } from "src/api/encounters/library/libraryModel.js";
import { readPcSheetRow } from "src/api/pcSheets/pcSheetModel.js";
import { dnd5ePool } from "src/db.js";
import { PrepActions } from "../../../../client/src/pages/EncounterManager/services/dnd5e/Actions/PrepActions.js";
import { damage, encounterEntity, encounterState, removeEntity } from "../../fixtures/encounters.js";
import { createCompendium } from "../../support/compendium.js";
import { createCampaign } from "../../support/factories.js";
import { asOlderServer } from "../../support/olderWithdrawals.js";
import { scriptedEncounterClient } from "../../support/scriptedEncounterClient.js";
import { emitWithAck, startSocketServer } from "../../support/socket.js";

const library = "/encounters/library";
const roster = (expectedVersion: number, command: RosterRequest) =>
  ({ type: "roster", values: { expectedVersion, command } } as const);
const apply = (version: number, { id, revision }: EncounterComposition) =>
  roster(version, { type: "applyComposition", id, revision });

async function table() {
  const fixture = await createCompendium();
  const { gm, campaign, send, createEntity } = fixture;
  const scope = `?campaignId=${campaign.id}`;
  const member = async (key: string, name: string, role: CompositionMember["role"] = "creature"): Promise<CompositionMember> =>
    ({ key, templateId: (await createEntity(name, { role })).templateId, templateName: name, role });
  const scout = await member("a", "Scout");
  const squad: CompositionDefinition = { name: "Secret patrol", kind: "squad", members: [scout] };
  const save = async (data: CompositionDefinition | SaveRosterSelection, query = scope) =>
    (await send("post", library + query, data).expect(201)).body as EncounterComposition;
  const create = async (campaignId = campaign.id) =>
    ((await send("post", "/encounters", { campaignId, data: { name: "Gate" } }).expect(201)).body as { insertId: number }).insertId;
  const sockets = await startSocketServer();
  async function join(id: number, token = gm.token) {
    const client = await scriptedEncounterClient(await sockets.connect("/encounter", token), id, "Gate");
    const stored = async () => rosterState((await snapshots.getSnapshot(id))!);
    const request = (baseVersion: number, ...requestedEvents: unknown[]) =>
      emitWithAck(client.socket, "encounter:request", {
        encounterId: id, baseVersion, requestedEvents, requestId: crypto.randomUUID(),
      });
    const prep = new PrepActions(async (version, commands) => {
      const ack = await request(version, ...commands.map(command => roster(version, command)));
      return (ack as { success: boolean }).success;
    });
    const start = () => client.send({ type: "startCombat", values: {} });
    const journal = async () => actionModel.listAfter((await actionModel.currentRun(id, dnd5ePool))!, 0, dnd5ePool);
    const correction = async (version: number) => {
      const history = (await send("get", `/encounters/${id}/history`).expect(200)).body as EncounterHistory;
      return history.entries.find(entry => entry.version === version)?.correction;
    };
    async function correct(version: number) {
      const offer = await correction(version);
      if (!offer?.ok) throw new Error(`Missing correction for ${version}: ${offer?.reason}`);
      await client.send({ type: "history", values: offer.preview });
    }
    return { ...client, get state() { return client.state; }, id, prep, request, stored, start, journal, correction, correct };
  }
  return { ...fixture, scope, member, scout, squad, save, create, join };
}

test("Two patrols allocate separate labels, rollers, source clocks and recipients, even across correction", async () => {
  const { scout, member, save, squad, scope, send, create, join, player } = await table();
  const mage = await member("b", "Mage");
  const preset = (await send("post", "/effects" + scope, {
    name: "Veil", sources: [{ candidateId: localEffectCandidate("entity", mage.templateId) }],
    duration: { kind: "rounds", count: 3, anchor: "source", boundary: "end" },
    variants: [{ key: "greater", name: "Greater", rules: {
      conditions: [{ name: "invisible" }], concentration: true, saves: [
        { anchor: "source", boundary: "end", ability: "wis", dc: { kind: "fixed", value: 13 },
          onSuccess: "endRecipient", onFailure: "continue" },
      ],
    } }],
  }).expect(201)).body as LibraryEffect;
  const saved = await save({ ...squad, members: [
    { ...scout, groupKey: "g" }, { ...scout, key: "c", inReserve: true, privateLabel: "Spy" },
    { ...mage, groupKey: "g" },
  ], groups: [{ key: "g", name: "Patrol", rollerKey: "b", initiative: "roll" }], effects: [
    { type: "preset", effect: { kind: "library", id: preset.id, revision: 1 }, variantKey: "greater", source: { key: "b" },
      overrides: { suppress: ["invisible"] }, targets: [{ key: "a" }, { key: "c",
        overrides: { concentration: false, suppress: [], saves: [], duration: { kind: "manual" } } }] },
  ] });
  const host = await join(await create());
  // A natural 1 plus the mage's Dexterity modifier still beats the acting 1.
  await host.prep.add(0, [{ templateId: mage.templateId, initiative: 1 }, { templateId: mage.templateId, initiative: 0 }]);
  await host.start();
  const peer = await join(host.id, player.token);
  expect(await peer.prep.applyComposition(2, saved)).toBe(false);
  expect(await host.prep.applyComposition(2, saved)).toBe(true);
  expect(await host.prep.applyComposition(3, saved)).toBe(true);
  const twice = await host.stored();
  expect(twice.version).toBe(4);
  expect(scheduledSuccessor(twice)?.initiative).toBe(0);
  expect(twice.roster.groups).toMatchObject([
    { id: 1, memberIds: [2, 4], rollerId: 4 },
    { id: 2, memberIds: [5, 7], rollerId: 7 },
  ]);
  for (const group of twice.roster.groups) {
    expect(group.initiative).toBeGreaterThan(1);
    for (const id of group.memberIds) expect(twice.entityStates[id].initiative).toBe(group.initiative);
  }
  expect(twice.entityStates.slice(2).map(member => member.displayName)).toEqual([
    "Scout 1", "Scout 2", "Mage 3", "Scout 3", "Scout 4", "Mage 4",
  ]);
  const [first, second] = twice.effects!.applications;
  expect(new Set([first, second].flatMap(app => [app.id, ...app.recipients.map(r => r.id)])).size).toBe(6);
  for (const [app, id] of [[first, 2], [second, 5]] as const) {
    expect(app).toMatchObject({ source: id + 2, clock: { instanceId: id + 2 }, preset: { id: preset.id, revision: 1 },
      recipients: [{ instanceId: id }, { instanceId: id + 1, dormant: true, clock: null }] });
    expect(recipientEffect(app, app.recipients[0])).toMatchObject({ concentration: true,
      suppress: ["invisible"], saves: [{ dc: 13 }] });
    expect(recipientEffect(app, app.recipients[1])).toMatchObject({ concentration: false, suppress: [], saves: [] });
  }
  const journal = await host.journal();
  expect(journal).toHaveLength(3);
  expect(journal[2].appliedEvents.at(-1)?.type).toBe("effectChange");
  expect(JSON.stringify(journal[2].appliedEvents)).not.toContain(saved.name);
  await send("put", `/effects/${preset.id}${scope}`, { revision: 1, patch: { name: "Edited" } }).expect(200);
  expect(await host.prep.applyComposition(4, saved)).toBe(false);
  expect(await host.stored()).toEqual(twice);
  await host.correct(4);
  expect((await host.stored()).effects!.applications).toEqual([first]);
  await host.correct(4);
  const restored = await host.stored();
  expect(restored.effects).toEqual(twice.effects);
  expect(restored.roster).toEqual(twice.roster);
  await host.send({ type: "effect", values: { type: "remove", applicationId: first.id, revision: 1 } });
  await host.send(roster(7, { type: "deploy", memberIds: [6], hidden: false, timing: "normal" }));
  const final = await host.stored();
  expect(final.effects!.applications).toHaveLength(1);
  expect(final.effects!.applications[0].id).toBe(second.id);
  expect(final.entityStates[6].conditions).toContainEqual(expect.objectContaining({ name: "invisible" }));
  expect(final.entityStates[4].isConcentrating).toBe(false);
  expect(final.entityStates[7].isConcentrating).toBe(true);
  await peer.waitForVersion(final.version);
  expect(peer.state).toEqual(final);
});

test("A versioned selection saves only authored setup, and a renamed template leaves one empty encounter to retry", async () => {
  const { scout, create, join, save, send, scope, campaign } = await table();
  const host = await join(await create());
  await host.prep.add(0, [
    { templateId: scout.templateId, initiative: 0, group: { kind: "new", name: "Pair", rollerIndex: 1 } },
    { templateId: scout.templateId, privateLabel: "Decoy", displayName: "Captain", hidden: true,
      group: { kind: "same", pickIndex: 0 } },
  ]);
  const input: SaveRosterSelection = { kind: "template", name: "Outpost", selection: {
    encounterId: host.id, expectedVersion: 1, includeInitiative: true,
    members: [{ key: "b", instanceId: 1 }, { key: "a", instanceId: 0 }],
  }, effects: [{ type: "manual", name: "Guard", source: { key: "b" }, targets: [{ key: "a" }] }] };
  await host.send(damage(0, 8));
  await send("post", library + scope, input).expect(409);
  expect((await send("get", library + scope).expect(200)).body).toEqual([]);
  input.selection.expectedVersion = 2;
  const saved = await save(input);
  expect(saved.members[0]).toEqual({ ...scout, groupKey: "g1", affiliation: "enemy", hidden: false, inReserve: false });
  expect(saved.members[1]).toMatchObject({ key: "b", privateLabel: "Decoy", displayName: "Captain", hidden: true });
  expect(saved.groups).toEqual([{ key: "g1", name: "Pair", rollerKey: "b", initiative: 0 }]);
  const template = `/entities/${scout.templateId}${scope}`;
  await send("put", template, { data: { name: "Lookout" } }).expect(200);
  const result = await PrepActions.createFromComposition(saved, create, async id => (await join(id)).prep);
  expect(result.applied).toBe(false);
  const retry = await join(result.encounterId);
  expect(await retry.stored()).toMatchObject({ version: 0, entityStates: [] });
  await send("put", template, { data: { name: "Scout", hp: 34 } }).expect(200);
  expect(await retry.prep.applyComposition(0, saved)).toBe(true);
  expect(await retry.prep.applyComposition(0, saved)).toBe(false);
  const restored = await retry.stored();
  expect(restored.entityStates[0]).toMatchObject({ currentHp: 34, maxHp: 34, initiativeEntered: true, initiative: 0 });
  expect(restored.effects!.applications).toMatchObject([{ source: 1, recipients: [{ instanceId: 0 }] }]);
  const list = (await send("get", `/encounters/summaries?campaignId=${campaign.id}`).expect(200)).body;
  expect(list.encounters).toHaveLength(2);
});

test("A copy made from a revealed creature keeps its nickname and icon but starts disguised in the new fight", async () => {
  const { scout: { templateId }, create, join, save } = await table();
  const host = await join(await create());
  await host.prep.add(0, [{ templateId, displayName: "Chest" }, { templateId }]);
  await host.send({ type: "roster", values: { expectedVersion: 1,
    command: { type: "identity", instanceId: 0, disguised: false, icon: "chest" } } });
  expect((await host.stored()).entityStates[0].publicIdentity).toEqual({ disguised: false, icon: "chest" });
  const saved = await save({ kind: "squad", name: "Vault", selection: { encounterId: host.id, expectedVersion: 2,
    members: [{ key: "a", instanceId: 0 }, { key: "b", instanceId: 1 }] } });
  expect(saved.members.map(member => member.icon)).toEqual(["chest", undefined]);
  const next = await join(await create());
  expect(await next.prep.applyComposition(0, saved)).toBe(true);
  const [chest, scout] = (await next.stored()).entityStates;
  expect(chest).toMatchObject({ displayName: "Chest", displayNameSource: "explicit", publicIdentity: { disguised: true, icon: "chest" } });
  expect(scout.publicIdentity).toBeUndefined();
});

test("Reusing a legacy selection keeps its copies disguised, counted again without telling of a hidden one", async () => {
  const { scout: { templateId }, create, join, save } = await table();
  const id = await create();
  await snapshots.saveSnapshot(id, encounterState([
    encounterEntity(0, { templateId, displayName: "Scout 1", hidden: true }),
    encounterEntity(1, { templateId, displayName: "Scout 2", publicIdentity: { disguised: false, icon: "tent" } }),
    encounterEntity(2, { templateId, displayName: "Scout 3", displayNameSource: "explicit" }),
  ], { id, phase: "setup" }));
  const saved = await save({ kind: "squad", name: "Scouts", selection: {
    encounterId: id, expectedVersion: 0,
    members: [{ key: "a", instanceId: 0 }, { key: "b", instanceId: 1 }, { key: "c", instanceId: 2 }],
  } });
  expect(saved.members.map(({ displayName, icon, disguised }) => [displayName, icon, disguised]))
    .toEqual([[undefined, undefined, true], [undefined, "tent", true], ["Scout 3", undefined, undefined]]);
  const host = await join(await create());
  expect(await host.prep.applyComposition(0, saved)).toBe(true);
  const profiles = new Map([[templateId, { name: "Scout", role: "creature" as const }]]);
  const seen = async () => [...publicIdentities((await host.stored()).entityStates, profiles)].map(([id, { name, disguised, art }]) =>
    [id, name, disguised, art.kind]);
  const show = async (instanceId: number, value: boolean) =>
    host.send({ type: "setHidden", values: { targetId: instanceId, hidden: value } });
  expect(await seen()).toEqual([[1, "Scout", true, "icon"], [2, "Scout 3", true, "token"]]);
  // Showing the hidden copy or hiding the shown one closes the gap. The typed "Scout 3" stays as typed.
  await show(0, false);
  expect(await seen()).toEqual([[0, "Scout 1", true, "token"], [1, "Scout 2", true, "icon"], [2, "Scout 3", true, "token"]]);
  await show(1, true);
  expect(await seen()).toEqual([[0, "Scout", true, "token"], [2, "Scout 3", true, "token"]]);
  // A second squad counts on with the first.
  const { version } = await host.stored();
  expect(await host.prep.applyComposition(version, saved)).toBe(true);
  expect(await seen()).toEqual([[0, "Scout 1", true, "token"], [2, "Scout 3", true, "token"],
    [4, "Scout 2", true, "icon"], [5, "Scout 3", true, "token"]]);
  // Waiting copies count only once deployed, and saving the reused squad again keeps it so.
  await host.send(roster(version + 1, { type: "park", memberIds: [4] }));
  expect((await seen())[0]).toEqual([0, "Scout", true, "token"]);
  await host.send(roster(version + 2, { type: "deploy", memberIds: [4], hidden: false, timing: "normal" }));
  expect((await seen()).map(row => row[1])).toEqual(["Scout 1", "Scout 3", "Scout 2", "Scout 3"]);
  const again = await save({ kind: "squad", name: "Scouts again", selection: { encounterId: host.id, expectedVersion: version + 3,
    members: [{ key: "a", instanceId: 4 }] } });
  expect(again.members[0]).toMatchObject({ icon: "tent", disguised: true });
  expect(again.members[0].displayName).toBeUndefined();
});

const alarm: StartingEffect = { type: "manual", name: "Alarm", source: "environment", targets: [{ key: "a" }],
  overrides: {
    duration: { kind: "nextTurn", anchor: "target", boundary: "end" },
    saves: [{ anchor: "target", boundary: "start", ability: "wis", dc: { kind: "fixed", value: 12 },
      onSuccess: "endRecipient", onFailure: "continue" }],
  } };

test("The first reinforcement starts its turn once through replay and correction, and later arrivals wait", async () => {
  const { scout, squad, create, join, save, player } = await table();
  const saved = await save({ ...squad, effects: [alarm] });
  const host = await join(await create());
  await host.prep.add(0, [{ templateId: scout.templateId }]);
  await host.start();
  await asOlderServer(() => host.send(roster(2, { type: "park", memberIds: [0] })));
  const peer = await join(host.id, player.token);
  expect(currentSlot(await host.stored())).toBeUndefined();
  expect(await host.prep.applyComposition(3, saved)).toBe(true);
  const first = await host.stored();
  expect(currentSlot(first)?.memberIds).toEqual([1]);
  const effects = first.effects!;
  expect(effects.pending).toMatchObject([{ instanceId: 1, status: "due", save: { ability: "wis", dc: 12 } }]);
  expect(effects.nextId).toBeGreaterThan(effects.pending[0].id);
  expect(effects.applications[0].recipients[0].clock).toMatchObject({ waitingForStart: false, remaining: 1 });
  await peer.waitForVersion(4);
  expect(peer.state).toEqual(first);
  peer.socket.disconnect();
  await peer.reconnect();
  expect(peer.state).toEqual(first);
  await host.correct(4);
  const undone = await host.stored();
  expect(currentSlot(undone)).toBeUndefined();
  expect(undone.effects).toMatchObject({ pending: [], applications: [], nextId: effects.nextId });
  await host.correct(4);
  expect((await host.stored()).effects).toEqual(effects);
  expect(await host.prep.applyComposition(6, saved)).toBe(true);
  const second = await host.stored();
  expect(currentSlot(second)?.memberIds).toEqual([1]);
  expect(second.effects!.pending).toEqual(effects.pending);
  expect(second.effects!.applications[1].recipients[0].clock).toMatchObject({ waitingForStart: true });
  await peer.waitForVersion(7);
  expect(peer.applied).toEqual([4, 5, 6, 7]);
  expect(peer.state).toEqual(second);
});

test("A shared incoming turn triggers both members together after the PC seed and group placement", async () => {
  const { scout, member, squad, create, join, save } = await table();
  const pc = await member("b", "Elara", "pc");
  const saved = await save({ ...squad, members: [{ ...scout, groupKey: "g" }, { ...pc, groupKey: "g" }],
    groups: [{ key: "g", name: "Team", rollerKey: "a" }],
    effects: [{ ...alarm, targets: [{ key: "a" }, { key: "b" }] }] });
  const host = await join(await create());
  await host.prep.add(0, [{ templateId: scout.templateId }]);
  await host.start();
  await asOlderServer(() => host.send(roster(2, { type: "park", memberIds: [0] })));
  expect(await host.prep.applyComposition(3, saved)).toBe(true);
  const board = await host.stored();
  expect(currentSlot(board)?.memberIds).toEqual([1, 2]);
  const prompts = board.effects!.pending;
  expect(prompts.map(prompt => prompt.instanceId)).toEqual([1, 2]);
  expect(prompts[0].occurrenceId).toBe(prompts[1].occurrenceId);
  expect((await host.journal()).at(-1)!.appliedEvents.map(event => event.type))
    .toEqual(["rosterChange", "rosterChange", "seedPcVitals", "rosterChange", "effectChange"]);
  expect(await host.correction(4)).toMatchObject({ ok: false, reason: "handoff" });
});

test("The destination cannot substitute for stored scope, revision or an approved source", async () => {
  const { gm, create, join, save, send, scout, squad, scope, campaign } = await table();
  const other = await createCampaign(gm.user);
  const host = await join(await create());
  const local = await save(squad);
  const global = await save(squad, "");
  const foreign = await save(squad, `?campaignId=${other.id}`);
  const before = await host.stored();
  expect(await host.prep.applyComposition(0, foreign)).toBe(false);
  expect(await host.request(1, apply(0, local))).toMatchObject({ success: false });
  expect(await host.request(0, apply(1, local))).toMatchObject({ success: false });
  expect(await host.request(0, apply(0, local), apply(0, local))).toMatchObject({ success: false });
  const forged = { ...apply(0, local).values.command, members: [] };
  expect(await host.request(0, roster(0, forged))).toMatchObject({ success: false });
  await send("put", `${library}/${local.id}${scope}`, { revision: 1, patch: { name: "New" } }).expect(200);
  expect(await host.prep.applyComposition(0, local)).toBe(false);
  const path = `/entities/${scout.templateId}/campaigns${scope}`;
  await send("put", path, { campaignIds: [campaign.id] }).expect(200);
  expect(await host.prep.applyComposition(0, global)).toBe(false);
  await send("put", path, { campaignIds: [other.id] }).expect(200);
  expect(await host.prep.applyComposition(0, { ...local, revision: 2 })).toBe(false);
  expect(await host.stored()).toEqual(before);
  await send("put", `/entities/${scout.templateId}/campaigns?campaignId=${other.id}`, { campaignIds: null }).expect(200);
  expect(await host.prep.applyComposition(0, global)).toBe(true);
  expect((await host.stored()).entityStates).toHaveLength(1);
});

test("A denied actor rolls back the PC claim, then one guarded claim and release protect current carry", async () => {
  const { gm, member, scout, scope, campaign, squad, create, join, save, send, joinParty } = await table();
  const pc = await member("hero", "Elara", "pc");
  const other = await createCampaign(gm.user);
  const host = await join(await create());
  await host.prep.add(0, [{ templateId: scout.templateId, initiative: 10 }]);
  await host.start();
  const before = await host.stored();
  const binding = async () => (await readPcSheetRow(dnd5ePool, pc.templateId)).binding;
  const preset = (await send("post", "/effects" + scope, {
    name: "Signal", sources: [{ candidateId: localEffectCandidate("entity", scout.templateId) }],
  }).expect(201)).body as LibraryEffect;
  const effect: StartingEffect = { type: "preset", effect: { kind: "library", id: preset.id, revision: 1 },
    source: { key: pc.key }, targets: [{ key: scout.key }] };
  const data = { ...squad, members: [pc, scout] };
  // The save refuses an actor without the grant. An entry from before it did is still refused when it is used.
  const wrongActor = { ...data, effects: [effect] };
  await send("post", library + scope, wrongActor).expect(400);
  const id = await insertComposition(dnd5ePool, campaign.id, wrongActor);
  expect(await host.prep.applyComposition(2, { id, revision: 1 })).toBe(false);
  const saved = await save({ ...data, effects: [{ ...effect, source: { key: scout.key } }] });
  await send("put", `/entities/${pc.templateId}/campaigns${scope}`, { campaignIds: [other.id] }).expect(200);
  await joinParty(pc.templateId);
  expect(await host.prep.applyComposition(2, saved)).toBe(false);
  expect(await host.stored()).toEqual(before);
  expect(await binding()).toBeNull();
  expect(await host.journal()).toHaveLength(1);
  await send("put", `/entities/${pc.templateId}/campaigns?campaignId=${other.id}`,
    { campaignIds: [campaign.id, other.id] }).expect(200);
  expect(await host.prep.applyComposition(2, saved)).toBe(true);
  expect(await binding()).toEqual({ encounterId: host.id, instanceId: 1 });
  const action = (await host.journal()).at(-1)!;
  expect(action.appliedEvents.map(event => event.type)).toEqual(["rosterChange", "seedPcVitals", "rosterChange", "effectChange"]);
  expect(action.pcAuthority).toMatchObject([{ kind: "claim", instanceId: 1 }]);
  expect(await host.prep.applyComposition(3, saved)).toBe(false);
  await host.send(damage(1, 7));
  await host.send(removeEntity(1));
  expect(await binding()).toBeNull();
  expect(await host.correction(3)).toMatchObject({ ok: false, reason: "handoff" });
  expect(await host.prep.applyComposition(5, saved)).toBe(true);
  const readded = await host.stored();
  expect(readded.entityStates.at(-2)).toMatchObject({ instanceId: 3, currentHp: 13 });
  expect(await binding()).toEqual({ encounterId: host.id, instanceId: 3 });
  expect(readded.effects!.applications).toMatchObject([
    { source: 2, recipients: [{ instanceId: 2 }] },
    { source: 4, recipients: [{ instanceId: 4 }] },
  ]);
});

test("Legacy definitions with invalid inherited rules cannot bypass the live guard", async () => {
  const { squad, create, join, send, campaign, scope } = await table();
  const host = await join(await create());
  const before = await host.stored();
  const ward: StartingEffect = { type: "manual", name: "Ward", source: "environment", targets: [{ key: "a" }] };
  const linked: StartingEffect = { ...ward, source: { key: "a" }, overrides: { concentration: true } };
  const invalid: StartingEffect[][] = [
    [{ ...ward, overrides: { duration: { kind: "nextTurn", anchor: "source", boundary: "end" } },
      targets: [{ key: "a", overrides: { duration: { kind: "manual" } } }] }],
    [{ ...ward, overrides: { conditions: [{ name: "blinded" }], suppress: ["blinded"] },
      targets: [{ key: "a", overrides: { conditions: [] } }] }],
    [{ ...ward, overrides: { saves: [{ anchor: "source", boundary: "end", ability: "wis",
      dc: { kind: "fixed", value: 12 }, onSuccess: "endRecipient", onFailure: "continue" }] } }],
    [linked, linked],
  ];
  for (const effects of invalid) {
    const data = { ...squad, effects };
    await send("post", library + scope, data).expect(400);
    const id = await insertComposition(dnd5ePool, campaign.id, data);
    expect(await host.prep.applyComposition(0, { id, revision: 1 })).toBe(false);
  }
  expect(await host.stored()).toEqual(before);
});

/** A captain with two turns, two hidden scouts who share one at 0, two hounds in reserve and a hero who rolls
 * for one more scout. Two reminders read the same: one is linked to the hounds and one to the hero. */
async function gatehouse() {
  const base = await table();
  const { scout, member, create, join, joinParty } = base;
  const captain = await member("c", "Captain", "npc");
  const hound = await member("h", "Hound");
  const hero = await member("p", "Elara", "pc");
  await joinParty(hero.templateId);
  const host = await join(await create());
  const at = (command: RosterRequest) => host.send(roster(host.state.version, command));
  await host.prep.add(0, [
    { templateId: captain.templateId, initiative: 22 },
    { templateId: scout.templateId, quantity: 2, hidden: true, initiative: 0, group: { kind: "new", name: "Scouts" } },
    { templateId: hound.templateId, quantity: 2, inReserve: true, group: { kind: "new", name: "Hounds" } },
    { templateId: hero.templateId, inReserve: true, group: { kind: "new", name: "Escort" } },
    { templateId: scout.templateId, inReserve: true, group: { kind: "same", pickIndex: 3 } },
  ]);
  await at({ type: "addTurn", instanceId: 0, initiative: 12 });
  const remind = (memberIds: number[], entry: SlotId, round = 3) => host.send({ type: "schedule", values: { type: "create",
    id: scheduleOf(host.state).nextId, plan: { text: "Bring them in?", round, repeat: false, count: null, side: "start",
      link: { entry, name: "Patrol", memberIds } } } });
  await remind([3, 4], "group:2");
  await remind([5, 6], "group:3");
  const selection = (ids: number[], more: Partial<SaveRosterSelection["selection"]> = {}): SaveRosterSelection["selection"] =>
    ({ encounterId: host.id, expectedVersion: host.state.version, members: ids.map(instanceId => ({ instanceId, key: "m" + instanceId })), ...more });
  return { ...base, captain, hound, hero, host, at, remind, selection };
}

test("Saving a template asks about everyone left out, then keeps both turns, a deliberate 0 and its planned reminders", async () => {
  const { host, selection, send, save, scope } = await gatehouse();
  const before = await host.stored();
  const without = [0, 1, 2, 3, 4, 6];
  const input: SaveRosterSelection = { kind: "template", name: "West Gate",
    selection: selection(without, { includeInitiative: true, includeReminders: true }) };
  const refused = async (more: Partial<SaveRosterSelection["selection"]>) =>
    send("post", library + scope, { ...input, selection: { ...input.selection, ...more } }).expect(400);
  await refused({});
  await refused({ answers: { "turn:g3": "apart" } });
  await refused({ answers: { "turn:g3": { rollerKey: "m5" }, "reminder:1": "keep" } });
  expect((await send("get", library + scope).expect(200)).body).toEqual([]);
  const saved = await save({ ...input, selection: { ...input.selection, answers: { "turn:g3": "apart", "reminder:1": "keep" } } });
  expect(saved.members.map(({ key, groupKey, hidden, inReserve, initiative, extraTurn }) => [key, groupKey, hidden, inReserve, initiative, extraTurn])).toEqual([
    ["m0", undefined, false, false, 22, { initiative: 12 }],
    ["m1", "g1", true, false, undefined, undefined], ["m2", "g1", true, false, undefined, undefined],
    ["m3", "g2", false, true, undefined, undefined], ["m4", "g2", false, true, undefined, undefined],
    ["m6", undefined, false, true, undefined, undefined],
  ]);
  expect(saved.groups).toEqual([{ key: "g1", name: "Scouts", rollerKey: "m1", initiative: 0 }, { key: "g2", name: "Hounds", rollerKey: "m3" }]);
  const plan = { text: "Bring them in?", round: 3, repeat: false, count: null, side: "start" };
  expect(saved.reminders).toEqual([{ ...plan, link: ["m3", "m4"] }, { ...plan, link: ["m6"] }]);
  expect((await send("get", library + scope).expect(200)).body).toEqual([saved]);
  expect(await host.stored()).toEqual(before);
  // Totals are blank unless chosen, and a squad takes no reminder.
  const blank = await save({ kind: "squad", name: "West Gate", selection: selection([0, 1, 2]) });
  expect(blank.members[0].extraTurn).toEqual({});
  expect(blank.members[0].initiative).toBeUndefined();
  expect(blank.groups![0].initiative).toBeUndefined();
  expect(blank.reminders).toBeUndefined();
  await send("post", library + scope, { kind: "squad", name: "No", selection: selection([3, 4], { includeReminders: true,
    answers: { "reminder:1": "drop" } }) }).expect(400);
});

test("A total entered for a hero stays behind with them, also from the Grave, and a reminder keeps whoever of its entry stays", async () => {
  const { member, scout, save, create, join } = await table();
  const hero = await member("p", "Elara", "pc");
  const host = await join(await create());
  await host.prep.add(0, [
    { templateId: hero.templateId, group: { kind: "new", name: "Escort" } }, { templateId: scout.templateId, quantity: 2, group: { kind: "same", pickIndex: 0 } },
    { templateId: scout.templateId, quantity: 4, inReserve: true, group: { kind: "new", name: "Pack" } },
  ]);
  await host.send(roster(1, { type: "initiative", instanceId: 0, initiative: 18 }));
  await host.send({ type: "schedule", values: { type: "create", id: 1, plan: { text: "Now", round: 2, repeat: false, count: null, side: "start",
    link: { entry: "group:2", name: "Pack", memberIds: [3, 4, 5, 6] } } } });
  const saveWith = async (answer: OmissionAnswer) => save({ kind: "template", name: "Gate", selection: { encounterId: host.id, expectedVersion: host.state.version,
    members: [1, 2, 3, 4, 6].map(instanceId => ({ instanceId, key: "m" + instanceId })), includeInitiative: true, includeReminders: true,
    answers: { "turn:g1": answer, "turn:g2": { rollerKey: "m3" }, "reminder:0": "keep" } } });
  const totals = ({ members, groups = [] }: EncounterComposition) => [...members, ...groups].flatMap(({ initiative }) => initiative ?? []);
  const saved = await saveWith("apart");
  expect(totals(saved)).toEqual([]);
  expect(saved.reminders?.[0].link).toEqual(["m3", "m4", "m6"]);
  await host.start();
  await host.send({ type: "moveToGrave", values: { targetId: 0 } });
  expect((await host.stored()).roster.groups[0]).toMatchObject({ memberIds: [0, 1, 2], initiative: 18, initiativeEntered: true });
  expect(totals(await saveWith("apart"))).toEqual([]);
  expect(totals(await saveWith({ rollerKey: "m1" }))).toEqual([]);

  const there = await join(await create());
  await there.prep.add(0, [{ templateId: scout.templateId, quantity: 3 }]);
  expect(await there.prep.applyComposition(1, saved)).toBe(true);
  const board = await there.stored();
  expect(scheduleOf(board).reminders).toMatchObject([{ link: { name: "Pack", memberIds: [5, 6, 7] } }]);
  expect(linkedReserve(board, scheduleOf(board).reminders[0].link!)).toMatchObject({ waiting: [5, 6, 7], total: 3 });
});

test("A stored second turn or reminder that no board could take is refused, and older entries stay as they are", async () => {
  const { scout, member, squad, save, send, scope } = await table();
  const hero = await member("p", "Elara", "pc");
  const old = await save({ ...squad, members: [scout, { ...hero, initiative: 14 }] });
  const url = `${library}/${old.id}${scope}`;
  const plan = { text: "Now", round: 1, repeat: false, count: 20, side: "end" };
  for (const patch of [
    { reminders: [plan] },
    { members: [{ ...scout, extraTurn: { initiative: "roll" } }] }, { members: [{ ...scout, extraTurn: { initiative: 3, spent: true } }] },
    { members: [{ ...hero, extraTurn: { initiative: 3 } }] },
    { members: [{ ...scout, groupKey: "g", extraTurn: {} }], groups: [{ key: "g", name: "Pair", rollerKey: "a" }] },
  ]) await send("put", url, { revision: 1, patch }).expect(400);
  for (const reminder of [{ ...plan, id: 1 }, { ...plan, link: ["gone"] }, { ...plan, link: [] }, { ...plan, round: 0 }, { ...plan, text: " " }]) {
    await send("post", library + scope, { ...squad, kind: "template", reminders: [reminder] }).expect(400);
  }
  expect((await send("get", url).expect(200)).body).toEqual(old);
  await send("put", url, { revision: 1, patch: { name: "Renamed" } }).expect(200);
  expect((await send("get", url).expect(200)).body).toEqual({ ...old, name: "Renamed", revision: 2 });
});

test("Each use of a template is its own: fresh turns, entries and reminders, and one version that open work must notice", async () => {
  const { host, selection, save, create, join } = await gatehouse();
  const answers = { "turn:g3": "apart", "reminder:1": "keep" } as const;
  const saved = await save({ kind: "template", name: "West Gate",
    selection: selection([0, 1, 2, 3, 4, 6], { includeInitiative: true, includeReminders: true, answers }) });
  const next = await join(await create());
  expect(await next.prep.applyComposition(0, saved)).toBe(true);
  // A private edit of the GM lowers nothing that the second use then counts.
  await next.send({ type: "schedule", values: { type: "create", id: 3,
    plan: { text: "Own", round: 1, repeat: false, count: null, side: "start" } } });
  const once = await next.stored();
  expect(await next.prep.applyComposition(2, saved)).toBe(true);
  const board = await next.stored();
  expect(board.version).toBe(3);
  expect(playVersion(board) - playVersion(once)).toBe(1);
  expect(board.roster.extraTurns).toMatchObject([0, 6].map(instanceId => ({ instanceId, initiative: 12, initiativeEntered: true })));
  expect(board.roster.groups.map(({ id, memberIds, initiative, initiativeEntered }) => [id, memberIds, initiative, initiativeEntered])).toEqual([
    [1, [1, 2], 0, true], [2, [3, 4], 0, false], [3, [7, 8], 0, true], [4, [9, 10], 0, false],
  ]);
  const { reminders, due, done, edits } = scheduleOf(board);
  expect(reminders.map(({ id, revision, text, link }) => [id, revision, text, link])).toEqual([
    [1, 1, "Bring them in?", { entry: "group:2", name: "Hounds", memberIds: [3, 4] }], [2, 1, "Bring them in?", { entry: "actor:5", name: "Scout 3", memberIds: [5] }],
    [3, 1, "Own", undefined],
    [4, 1, "Bring them in?", { entry: "group:4", name: "Hounds", memberIds: [9, 10] }], [5, 1, "Bring them in?", { entry: "actor:11", name: "Scout 6", memberIds: [11] }],
  ]);
  expect([due, done, edits]).toEqual([[], [], 1]);
  expect(reminders.flatMap(({ link }) => link ? linkedReserve(board, link).status : [])).toEqual(Array(4).fill("waiting"));
  // Changing the source later reaches neither copy.
  await host.send({ type: "schedule", values: { type: "stop", id: 1, revision: 1 } });
  expect(await next.stored()).toEqual(board);
  // The run that players read about starts after them: no record of it holds a reminder.
  await next.start();
  const run = await next.journal();
  expect(run).toHaveLength(1);
  expect(run[0].appliedEvents.map(({ type }) => type)).not.toContain("remindersPlanned");
  expect(JSON.stringify(run)).not.toContain("Bring them in");
});

test("A template that would overfill the schedule adds nothing at all", async () => {
  const { squad, scout, save, create, join } = await table();
  const plan = { text: "Now", round: 1, repeat: false, count: null, side: "start" } as const;
  const saved = await save({ ...squad, members: [scout], kind: "template", reminders: Array.from({ length: 101 }, () => plan) });
  const host = await join(await create());
  expect(await host.prep.applyComposition(0, saved)).toBe(true);
  const before = await host.stored();
  expect(await host.prep.applyComposition(1, saved)).toBe(false);
  expect(await host.stored()).toEqual(before);
});

test("In a running fight a template brings both turns and no reminder, and Undo and Redo around other work restore just that", async () => {
  const { scout, member, squad, save, create, join } = await table();
  const captain = await member("c", "Captain", "npc");
  const wolf = await member("w", "Wolf");
  const saved = await save({ ...squad, kind: "template", members: [{ ...captain, initiative: 5, extraTurn: { initiative: 25 } }, wolf],
    reminders: [{ text: "ZZ-secret", round: 2, repeat: false, count: null, side: "start", link: ["w"] }] });
  const host = await join(await create());
  await host.prep.add(0, [{ templateId: scout.templateId, initiative: 10 }]);
  await host.send({ type: "schedule", values: { type: "create", id: 1,
    plan: { text: "Own", round: 4, repeat: false, count: null, side: "start" } } });
  await host.start();
  expect(await host.prep.applyComposition(3, saved)).toBe(true);
  const added = await host.stored();
  expect(added.roster.extraTurns).toMatchObject([{ instanceId: 1, initiative: 25, initiativeEntered: true }]);
  expect(currentSlot(added)?.memberIds).toEqual([0]);
  expect(scheduleOf(added).reminders.map(({ text }) => text)).toEqual(["Own"]);
  await host.send(damage(0, 3));
  await host.send({ type: "schedule", values: { type: "edit", id: 1, revision: 1,
    plan: { text: "Own, later", round: 5, repeat: false, count: null, side: "start" } } });
  await host.correct(4);
  const undone = await host.stored();
  expect(undone.entityStates.map(({ instanceId, currentHp }) => [instanceId, currentHp])).toEqual([[0, added.entityStates[0].currentHp - 3]]);
  expect(undone.roster.extraTurns).toBeUndefined();
  expect(scheduleOf(undone).reminders).toMatchObject([{ text: "Own, later" }]);
  await host.send(damage(0, 1));
  await host.correct(4);
  const redone = await host.stored();
  expect(redone.roster).toEqual(added.roster);
  expect(redone.entityStates.slice(1)).toEqual(added.entityStates.slice(1));
  expect(redone.entityStates[0].currentHp).toBe(added.entityStates[0].currentHp - 4);
  expect(scheduleOf(redone).reminders).toMatchObject([{ text: "Own, later" }]);
  // The template's own reminder is in no record of the run.
  const run = await host.journal();
  expect(run[1].appliedEvents.some(({ type }) => type === "remindersPlanned")).toBe(false);
  expect(JSON.stringify(run)).not.toContain("ZZ-secret");
});

test("Added to an emptied fight, a combatant with two turns begins at its higher one, once", async () => {
  const { scout, squad, member, create, join, save } = await table();
  const captain = await member("c", "Captain", "npc");
  const saved = await save({ ...squad, members: [scout, { ...captain, initiative: 5, extraTurn: { initiative: 25 } }] });
  const host = await join(await create());
  await host.prep.add(0, [{ templateId: scout.templateId, initiative: 30 }]);
  await host.start();
  await asOlderServer(() => host.send(roster(2, { type: "park", memberIds: [0] })));
  const { turnGeneration, currentRound } = await host.stored();
  expect(await host.prep.applyComposition(3, saved)).toBe(true);
  const board = await host.stored();
  expect(currentSlot(board)?.id).toBe("extra:2");
  expect([board.turnGeneration, board.currentRound]).toEqual([turnGeneration + 1, currentRound]);
  expect(board.roster.schedule.remaining).toEqual(["actor:2", "actor:1"]);
  // The second turn opened it, so an Undo of what that start was read from waits for this addition.
  const action = (await host.journal()).at(-1)!;
  expect(action.appliedEvents.map(({ type, values }) => type === "rosterChange" && "type" in values && values.type)).toEqual(["add", "add", "addTurn"]);
  expect(action.readKeys).toEqual(expect.arrayContaining(["settings:automation", "reaction:2", "linkEdit:timing:2:start"]));
});

test("A named player character already on the board stops the use, wherever they are, and leaving them out opens it again", async () => {
  const { hero, scout, selection, save, send, create, join, scope } = await gatehouse();
  const effects: StartingEffect[] = [{ type: "manual", name: "Bless", source: { key: "m5" }, targets: [{ key: "m0" }] }];
  // The hero rolls for a shared turn, blesses the captain and is who a reminder is about.
  const saved = await save({ kind: "template", name: "With Elara", effects,
    selection: selection([0, 1, 2, 3, 4, 5, 6], { includeReminders: true }) });
  expect(saved.groups?.[2]).toMatchObject({ rollerKey: "m5" });
  const places: { add: { hidden?: boolean; inReserve?: boolean }; bury?: true }[] = [{ add: {} }, { add: { hidden: true } }, { add: { inReserve: true } }, { add: {}, bury: true }];
  for (const { add, bury } of places) {
    const there = await join(await create());
    // Reviewed on the empty board, then the hero arrives.
    await there.prep.add(0, [{ templateId: hero.templateId, ...add }, { templateId: scout.templateId }]);
    expect(await there.prep.applyComposition(0, saved)).toBe(false);
    if (bury) {
      await there.start();
      await there.send({ type: "moveToGrave", values: { targetId: 0 } });
    }
    const before = await there.stored();
    expect(await there.prep.applyComposition(before.version, saved)).toBe(false);
    expect(await there.stored()).toEqual(before);
  }
  const { members, groups, reminders } = saved;
  const patch = leaveOut({ members, groups, reminders, effects }, new Set(["m5"]),
    { "turn:g3": { rollerKey: "m6" }, "effect:0": "keep", "reminder:1": "drop" })!;
  const edited = (await send("put", `${library}/${saved.id}${scope}`, { revision: 1, patch }).expect(200)).body as EncounterComposition;
  const there = await join(await create());
  await there.prep.add(0, [{ templateId: hero.templateId }]);
  expect(await there.prep.applyComposition(1, edited)).toBe(true);
  const board = await there.stored();
  expect(board.roster.groups.at(-1)).toMatchObject({ name: "Escort", memberIds: [6], rollerId: 6 });
  expect(board.effects!.applications).toMatchObject([{ source: "manual", recipients: [{ instanceId: 1 }] }]);
  expect(scheduleOf(board).reminders).toMatchObject([{ link: { memberIds: [4, 5] } }]);
});

test("Twice saved, applied and revealed, an old automatic scout keeps its icon and starts disguised again", async () => {
  const { scout: { templateId }, create, join, save } = await table();
  const id = await create();
  await snapshots.saveSnapshot(id, encounterState([
    encounterEntity(0, { templateId, displayName: "Scout 1", hidden: true }),
    encounterEntity(1, { templateId, displayName: "Scout 2", publicIdentity: { disguised: true, icon: "tent" } }),
    encounterEntity(2, { templateId, displayName: "Scout 3", displayNameSource: "explicit" }),
  ], { id, phase: "setup" }));
  const profiles = new Map([[templateId, { name: "Scout", role: "creature" as const }]]);
  let from = id, ids = [0, 1, 2];
  for (let cycle = 0; cycle < 2; cycle++) {
    const { version } = (await snapshots.getSnapshot(from))!;
    const saved = await save({ kind: "squad", name: "Scouts", selection: { encounterId: from, expectedVersion: version,
      members: ids.map((instanceId, index) => ({ instanceId, key: "k" + index })) } });
    expect(saved.members.map(({ displayName, icon, disguised }) => [displayName, icon, disguised]))
      .toEqual([[undefined, undefined, true], [undefined, "tent", true], ["Scout 3", undefined, undefined]]);
    const host = await join(await create());
    expect(await host.prep.applyComposition(0, saved)).toBe(true);
    const seen = () => [...publicIdentities(host.state.entityStates, profiles)].map(([, { name, disguised, art }]) => [name, disguised, art.kind]);
    const reveal = (instanceId: number, edit: { disguised?: false; hidden?: boolean }) => host.send(edit.hidden === undefined
      ? roster(host.state.version, { type: "identity", instanceId, disguised: false })
      : { type: "setHidden", values: { targetId: instanceId, hidden: edit.hidden } });
    expect(seen()).toEqual([["Scout", true, "icon"], ["Scout 3", true, "token"]]);
    await reveal(1, { disguised: false });
    expect(seen()[0]).toEqual(["Scout", false, "template"]);
    // Numbers stay close together, and the typed "Scout 3" as typed.
    await reveal(0, { hidden: false });
    expect(seen()).toEqual([["Scout 1", true, "token"], ["Scout 2", false, "template"], ["Scout 3", true, "token"]]);
    await reveal(0, { hidden: true });
    from = host.id;
  }
});

const wisSave = { ability: "wis", dc: { kind: "sourceDC" }, anchor: "target", boundary: "end", onSuccess: "endRecipient", onFailure: "continue" } as const;
const minute = { kind: "minutes", count: 1, anchor: "source", boundary: "start" } as const;
const leaving = (level: number, effect?: object) => ({
  name: "Grip", source: "HB", level, school: "enchantment", ritual: false, concentration: true,
  castingTime: "1 action", castingUnit: "action", range: "Self", components: { v: true, s: true, m: false },
  materialConsumed: false, duration: "1 minute", description: "Held.", classes: [], damageTypes: [], saves: [], conditions: [], aliases: [],
  cast: { steps: effect ? [{ targets: { who: "self" }, test: null, results: [{ on: "always", kind: "effect" }] }] : [], ...(effect && { effect }) },
});

test("a spell that lost what a template uses reads as changed, and the template can still be corrected or deleted", async () => {
  const { squad, save, send, scope } = await table();
  const { id } = (await send("post", "/spells", { ...leaving(1, { duration: minute, variants: [{ key: "tight", name: "Tight", rules: {} }],
    bySlot: [{ from: 3, duration: { ...minute, count: 10 } }] }), placement: { campaignIds: null, hidden: false } }).expect(201)).body.spell as { id: number };
  const effect: StartingEffect = { type: "preset", effect: { kind: "spell", id, revision: 1 }, variantKey: "tight", castLevel: 3,
    source: { key: "a" }, targets: [{ key: "a" }] };
  const [saved, second] = [await save({ ...squad, effects: [effect] }), await save({ ...squad, effects: [effect] })];
  const read = async () => (await send("get", library + scope).expect(200)).body as EncounterComposition[];
  const url = `${library}/${saved.id}${scope}`;
  const patch = (next: StartingEffect) => send("put", url, { revision: 1, patch: { effects: [next] } });
  // The variant goes and the level rises above the stored slot. Later the whole effect goes.
  await send("put", `/spells/${id}${scope}`, leaving(5, { duration: minute })).expect(200);
  expect((await read()).map(row => row.changed)).toEqual([true, true]);
  await patch(effect).expect(409);
  await patch({ ...effect, effect: { kind: "spell", id, revision: 2 } }).expect(400);
  await patch({ type: "preset", effect: { kind: "spell", id, revision: 2 }, source: { key: "a" }, targets: [{ key: "a" }] }).expect(200);
  await send("put", `/spells/${id}${scope}`, leaving(5)).expect(200);
  expect((await read()).map(row => row.changed)).toEqual([true, true]);
  await send("delete", `${library}/${second.id}${scope}`, { revision: 1 }).expect(204);
  await send("put", `/spells/${id}/visibility${scope}`, { scope: "campaign", hidden: true }).expect(200);
  expect(await read()).toHaveLength(1);
});

test("a starting effect needs a save DC from its source or by hand, when it is saved and again when it is used", async () => {
  const { squad, scout, save, send, scope, create, join } = await table();
  const { id } = (await send("post", "/spells", { ...leaving(2, { duration: minute, saves: [wisSave] }),
    placement: { campaignIds: null, hidden: false } }).expect(201)).body.spell as { id: number };
  const effect: StartingEffect = { type: "preset", effect: { kind: "spell", id, revision: 1 }, source: { key: "a" }, targets: [{ key: "a" }] };
  const refused = await send("post", library + scope, { ...squad, effects: [effect] }).expect(400);
  expect(refused.body.message).toMatch(/no save DC/);
  const fixed = await save({ ...squad, effects: [{ ...effect, overrides: { saves: [{ ...wisSave, dc: { kind: "fixed", value: 13 } }] } }] });
  const casts = (spellcasting: object[]) => send("put", `/entities/${scout.templateId}`, { data: { spellcasting } }).expect(200);
  await casts([{ name: "Spellcasting", descriptions: ["Cast."], ability: "cha", saveDc: 15, levels: [{ level: 2, spells: [{ name: "Grip", spellId: id }] }] }]);
  const own = await save({ ...squad, effects: [effect] });
  const host = await join(await create());
  expect(await host.prep.applyComposition(0, fixed)).toBe(true);
  expect(await host.prep.applyComposition(1, own)).toBe(true);
  expect((await host.stored()).effects!.applications.map(app => app.snapshot.saves[0].dc)).toEqual([13, 15]);
  await casts([]);
  expect(await host.prep.applyComposition(2, own)).toBe(false);
  expect(await host.prep.applyComposition(2, fixed)).toBe(true);
});
