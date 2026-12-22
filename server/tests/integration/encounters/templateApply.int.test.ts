import { expect, test } from "vitest";
import { publicIdentities } from "shared/domain/encounters/dnd5e/publicIdentity.js";
import type { CompositionDefinition, CompositionMember, EncounterComposition, StartingEffect } from "shared/DTO/encounterLibrary.js";
import type { EncounterHistory } from "shared/DTO/encounterHistory.js";
import { localEffectCandidate, type LibraryEffect } from "shared/DTO/effects/library.js";
import { recipientEffect } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import type { RosterRequest, SaveRosterSelection } from "shared/domain/encounters/dnd5e/combat/rosterRequest.js";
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
    { type: "preset", presetId: preset.id, revision: 1, variantKey: "greater", source: { key: "b" },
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
  const effect: StartingEffect = { type: "preset", presetId: preset.id, revision: 1,
    source: { key: pc.key }, targets: [{ key: scout.key }] };
  const data = { ...squad, members: [pc, scout] };
  const wrongActor = await save({ ...data, effects: [effect] });
  expect(await host.prep.applyComposition(2, wrongActor)).toBe(false);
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
