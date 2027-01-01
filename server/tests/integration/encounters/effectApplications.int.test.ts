import { expect, test } from "vitest";
import type { EffectOffer, EffectSuggestion, LibraryEffect } from "shared/DTO/effects/library.js";
import type { EffectPreset } from "shared/DTO/effects/types.js";
import type { EncounterHistory } from "shared/DTO/encounterHistory.js";
import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import type { ApplicationIntent } from "shared/domain/encounters/dnd5e/combat/applicationEvents.js";
import { heldConcentration, projectEffects } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { pcBuildOrigin } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { expectedPcCommandDomains } from "shared/domain/encounters/dnd5e/pcResources.js";
import { pcCastingFixture } from "shared/domain/encounters/dnd5e/pcCastingFixtures.testSupport.js";
import { addSharedEffect } from "../../fixtures/libraryEffects.js";
import snapshots from "src/api/encounters/dnd5e/dnd5eEncounterSnapshotsModel.js";
import encounterService from "src/api/encounters/encounterService.js";
import actionModel from "src/api/encounters/history/actionModel.js";
import { storePcBuild } from "src/api/pcSheets/pcSheetModel.js";
import { dnd5ePool, withTransaction } from "src/db.js";
import { EffectActions } from "../../../../client/src/pages/EncounterManager/services/dnd5e/Actions/EffectActions.js";
import { import5eToolsSpells } from "src/imports/5etools/5eToolsSpellImportService.js";
import { addEntity, damage } from "../../fixtures/encounters.js";
import { createCompendium } from "../../support/compendium.js";
import { createPlayer } from "../../support/factories.js";
import { scriptedEncounterClient } from "../../support/scriptedEncounterClient.js";
import { emitWithAck, startSocketServer } from "../../support/socket.js";

const effect = (values: ApplicationIntent) => ({ type: "effect", values } as const);
const save = { ability: "wis", dc: { kind: "sourceDC" }, anchor: "target", boundary: "end",
  onSuccess: "endRecipient", onFailure: "continue" } as const;
/** A cast that leaves an effect with that save. */
const leaves = (more: object = {}) => ({
  steps: [{ targets: { who: "self" }, test: null, results: [{ on: "always", kind: "effect" }] }],
  effect: { duration: { kind: "minutes", count: 1, anchor: "source", boundary: "start" }, saves: [save], ...more },
});
const targets = [0, 1, 2].map(instanceId => ({ instanceId }));
const ward: EffectPreset = {
  name: "Ward", reference: "Ward rules", concentration: true,
  duration: { kind: "minutes", count: 1, anchor: "source", boundary: "start" },
  variants: [
    { key: "area", name: "Area", rules: {} },
    { key: "failed", name: "Failed save", rules: { conditions: [{ name: "restrained" }] } },
  ],
};

async function table() {
  const fixture = await createCompendium();
  const { gm, player, campaign, send, createEntity, joinParty } = fixture;
  const scope = `?campaignId=${campaign.id}`;
  const id = await encounterService.insertEncounter("dnd5e", {
    system_id: await encounterService.getSystemId("dnd5e"), campaign_id: campaign.id, name: "Grove", gm_notes: [],
  }, gm.user);
  const pc = (await createEntity("Elara", { role: "pc" })).templateId;
  await joinParty(pc);
  const guard = (await createEntity("Guard")).templateId;
  const assign = (template: number, userIds: number[]) =>
    send("put", `/entities/${template}/controllers`, { userIds }).expect(200);
  await assign(pc, [player.user.id]);
  const sheet = async () =>
    (await send("get", `/entities/${pc}/pc-sheet${scope}`, undefined, player.token).expect(200)).body as PcSheet;
  const server = await startSocketServer();
  const connect = async (token: string) => scriptedEncounterClient(await server.connect("/encounter", token), id, "Grove");
  const host = await connect(gm.token);
  async function start() {
    await host.send([addEntity(pc), addEntity(guard), addEntity(guard), { type: "startCombat", values: {} }]);
    return connect(player.token);
  }
  const stored = async () => (await snapshots.getSnapshot(id))!;
  const journal = async () => actionModel.listAfter((await actionModel.currentRun(id, dnd5ePool))!, 0, dnd5ePool);
  async function correction(version: number) {
    const history = (await send("get", `/encounters/${id}/history`, undefined, player.token).expect(200)).body as EncounterHistory;
    return history.entries.find(entry => entry.version === version)?.correction;
  }
  async function refuse(client: typeof host, values: unknown) {
    const before = await stored();
    const length = (await journal()).length;
    const ack = await emitWithAck(client.socket, "encounter:request", {
      encounterId: id, baseVersion: before.version, requestId: crypto.randomUUID(), requestedEvents: [{ type: "effect", values }],
    });
    expect(ack).toMatchObject({ success: false });
    expect(await stored()).toEqual(before);
    expect(await journal()).toHaveLength(length);
  }
  return { ...fixture, id, scope, pc, guard, assign, host, start, sheet, stored, journal, correction, refuse };
}

test("One three-person application keeps the chosen rules across library changes, reconnect and player correction", async () => {
  const { id, scope, send, host, start, stored, journal, correction, refuse } = await table();
  const presetId = await addSharedEffect(ward);
  const client = await start();
  const opening = client.state.version;
  const command = { type: "preset", source: 0, effect: { kind: "library", id: presetId, revision: 1 }, variantKey: "failed", targets: [
    targets[0], targets[1], { instanceId: 2, overrides: { concentration: false, conditions: [], reference: null } },
  ] } satisfies ApplicationIntent;
  const actions = new EffectActions(async (events, expected, opening) => {
    const ack = await emitWithAck(client.socket, "encounter:request", {
      encounterId: id, requestId: crypto.randomUUID(), baseVersion: expected ?? opening, requestedEvents: events,
    });
    return (ack as { success: boolean }).success;
  });
  await host.send(damage(1, 1));
  await client.waitForVersion(opening + 1);
  expect(await actions.apply(opening, command)).toBe(true);
  await client.waitForVersion(opening + 2);
  const saved = await stored();
  expect(saved).toEqual(client.state);
  const app = saved.effects!.applications[0];
  expect(app).toMatchObject({ preset: { kind: "library", id: presetId, revision: 1 }, source: 0, clock: { remaining: 10 },
    snapshot: { name: "Ward", variant: { key: "failed", name: "Failed save" }, conditions: [{ name: "restrained" }] } });
  expect(app.recipients).toHaveLength(3);
  expect(saved.entityStates.map(row => row.conditions?.map(c => c.name))).toEqual([["restrained"], ["restrained"], []]);
  const third = projectEffects(saved.effects!, 2).effects[0].snapshot;
  expect(third.concentration).toBe(false);
  expect(third.reference).toBeUndefined();
  const action = (await journal()).at(-1)!;
  expect(action.appliedEvents.map(event => event.type)).toEqual(["effectChange"]);
  await send("put", `/effects/${presetId}${scope}`, { revision: 1, patch: { name: "Changed" } }).expect(200);
  await refuse(client, { ...command, concentration: "replace" });
  await send("delete", `/effects/${presetId}${scope}`, { revision: 2 }).expect(204);
  await refuse(client, { ...command, effect: { ...command.effect, revision: 2 }, concentration: "replace" });
  client.socket.disconnect();
  await client.reconnect();
  expect(client.state).toEqual(saved);

  async function correct() {
    const offer = await correction(action.version);
    if (!offer?.ok) throw new Error("No correction offered");
    await client.send({ type: "history", values: offer.preview });
  }
  await correct();
  expect((await stored()).effects!.applications).toEqual([]);
  await correct();
  expect((await stored()).effects).toEqual(saved.effects);
  const remove = { type: "remove", applicationId: app.id, revision: app.revision } as const;
  expect(await actions.apply(saved.version, remove)).toBe(false);
  expect((await stored()).effects).toEqual(saved.effects);
  expect(await actions.apply(client.state.version, remove)).toBe(true);
  expect((await stored()).effects!.applications).toEqual([]);
});

test("Reassigning the caster invalidates an open Redo even when the player still controls the recipient", async () => {
  const { id, player, pc, guard, assign, start, correction, stored, journal } = await table();
  const other = await createPlayer();
  await assign(guard, [player.user.id]);
  const presetId = await addSharedEffect(ward);
  const client = await start();
  await client.send(effect({ type: "preset", source: 0, effect: { kind: "library", id: presetId, revision: 1 }, variantKey: "area", targets: [targets[1]] }));
  const applied = await stored();
  expect(applied.entityStates[0].isConcentrating).toBe(true);
  const undo = await correction(applied.version);
  if (!undo?.ok) throw new Error("No undo offered");
  await client.send({ type: "history", values: undo.preview });
  const redo = await correction(applied.version);
  if (!redo?.ok) throw new Error("No redo offered");
  const before = await stored();
  const history = await journal();
  expect(before.entityStates[0].isConcentrating).toBe(false);

  await assign(pc, [other.user.id]);
  const ack = await emitWithAck(client.socket, "encounter:request", {
    encounterId: id, baseVersion: before.version, requestId: crypto.randomUUID(),
    requestedEvents: [{ type: "history", values: redo.preview }],
  });
  expect(ack).toMatchObject({ success: false });
  expect(await stored()).toEqual(before);
  expect(await journal()).toEqual(history);
  expect(await correction(applied.version)).toEqual({ ok: false, reason: "unavailable" });
});

test("A spell's effect and a linked one recheck the acting PC's grant and control, freezes DCs and never spends a slot", async () => {
  const { createOption, player, send, scope, pc, guard, assign, sheet, start, stored, journal, refuse } = await table();
  const wizard = await createOption("Wizard", { kind: "class" });
  const gift = await createOption("Forest Gnome");
  const spell = (await send("post", "/spells", {
    name: "Speak with Animals", source: "HB", level: 1, school: "divination", ritual: true, concentration: true,
    castingTime: "1 action", castingUnit: "action", range: "Self", components: { v: true, s: true, m: false },
    materialConsumed: false, cast: leaves({ variants: [{ key: "area", name: "Area", rules: {} }] }), duration: "10 minutes", description: "Quiet voices.", classes: ["Wizard"],
    damageTypes: [], saves: [], conditions: [], aliases: [], placement: { campaignIds: null, hidden: false },
  }).expect(201)).body.spell as { id: number };
  const { build } = pcCastingFixture("gnome");
  build.classes[0].origin = pcBuildOrigin(wizard);
  build.features[0].source.catalogId = gift.id;
  build.spellSources[0].origin.catalogId = gift.id;
  build.spellSources[0].spells[0].spellId = spell.id;
  build.spellSources[0].dcOverride = 17;
  await withTransaction(dnd5ePool, db => storePcBuild(db, pc, build, 1));
  const link = { candidateId: `local:option:${gift.id}` };
  const presetId = await addSharedEffect({ ...ward, sources: [link], saves: [save] });
  const client = await start();
  const before = await sheet();
  expect(before.calculated.pools).toContainEqual(expect.objectContaining({ id: "slot:1", current: 4 }));
  const command = { type: "preset", source: 0, effect: { kind: "spell", id: spell.id, revision: 1 }, variantKey: "area",
    overrides: { concentration: false }, targets: [targets[1],
      { instanceId: 2, overrides: { saves: [{ ...save, ability: "dex" }] } }] } satisfies ApplicationIntent;
  const linked = { ...command, effect: { kind: "library", id: presetId, revision: 1 } } satisfies ApplicationIntent;
  await refuse(client, { ...command, effect: { ...command.effect, revision: 2 } });
  await client.send(effect(command));
  const app = (await stored()).effects!.applications[0];
  expect(app.snapshot).toMatchObject({ concentration: false, sources: [], conditions: [], saves: [{ dc: 17 }] });
  expect(app.recipients[1].overrides.saves).toMatchObject([{ ability: "dex", dc: { kind: "fixed", value: 17 } }]);
  expect(JSON.stringify((await journal()).at(-1)!.appliedEvents)).not.toMatch(/pinned|local:|Forest Gnome|spellSources|matchedSources/);
  const hidden = (value: boolean) => send("put", `/pc-options/${gift.id}/visibility`, { hidden: value }).expect(200);
  await hidden(true);
  expect((await sheet()).calculated.spells[0].prepared).toBe(true);
  await refuse(client, command);
  await refuse(client, linked);
  await hidden(false);
  await send("put", `/spells/${spell.id}/visibility${scope}`, { scope: "campaign", hidden: true }).expect(200);
  await refuse(client, command);
  const manual = { type: "apply", source: 0, targets, preset: { name: "Whisper" } } satisfies ApplicationIntent;
  await refuse(client, { ...manual, preset: { ...manual.preset, sources: [link] } });
  await refuse(client, { ...manual, overrides: { saves: [save] } });
  await client.send(effect(manual));
  const latest = (await stored()).effects!.applications;
  expect(latest[0]).toEqual(app);
  expect(latest[1].snapshot).toMatchObject({ name: "Whisper", sources: [], conditions: [], saves: [] });
  const after = await sheet();
  expect(after.play).toEqual(before.play);
  expect(after.calculated.pools).toEqual(before.calculated.pools);
  await send("put", `/spells/${spell.id}/visibility${scope}`, { scope: "campaign", hidden: false }).expect(200);
  await client.send(effect(linked));
  expect((await stored()).effects!.applications.at(-1)!.snapshot).toMatchObject({ saves: [{ dc: 17 }] });
  await client.send(effect(command));
  await assign(guard, [player.user.id]);
  await assign(pc, []);
  await refuse(client, command);
});

test("A staff's spell applies its printed save DC over the wearer's, until the spell is hidden or another grant conflicts", async () => {
  const { createItem, player, send, scope, pc, sheet, start, stored, refuse } = await table();
  const spell = (await send("post", "/spells", {
    name: "Hold Person", source: "HB", level: 2, school: "enchantment", ritual: false, concentration: true,
    castingTime: "1 action", castingUnit: "action", range: "60 feet", components: { v: true, s: true, m: false },
    materialConsumed: false, cast: leaves(), duration: "1 minute", description: "Held.", classes: ["Wizard"],
    damageTypes: [], saves: ["wis"], conditions: [], aliases: [], placement: { campaignIds: null, hidden: false },
  }).expect(201)).body.spell as { id: number };
  // Saving the item links the spell by its name.
  const staff = await createItem("Staff", { requiresAttunement: true, details: { charges: 1, recharge: "dawn",
    effects: [{ kind: "spell", name: "Hold Person", saveDc: 12, cost: { kind: "charges", amount: 1 } }] } });
  await send("put", `/entities/${pc}`, { data: { abilityScores: { str: 10, dex: 10, con: 10, int: 18, wis: 16, cha: 10 } } }).expect(200);
  const saveSources = async (...more: object[]) => {
    const { build, revisions } = await sheet();
    await send("put", `/entities/${pc}/pc-sheet/build${scope}`, { expectedRevision: revisions.build, build: { ...build, spellSources: [
      { id: "book", origin: { name: "Book" }, ability: "int", spells: [{ id: "light", name: "Light", level: 0, availability: "alwaysPrepared" }] }, ...more,
    ] } }, player.token).expect(200);
  };
  await saveSources();
  await send("put", `/entities/${pc}/inventory${scope}`, { items: [{ name: "Staff", quantity: 1, itemId: staff.id }] }, player.token).expect(200);
  const { inventory, revisions } = await sheet();
  await send("post", `/entities/${pc}/pc-sheet/commands${scope}`, { kind: "attune", rowId: inventory.items[0].rowId, completedRest: true,
    expected: Object.fromEntries(expectedPcCommandDomains("attune").map(domain => [domain, revisions[domain]])) }, player.token).expect(200);
  const { calculated } = await sheet();
  expect(calculated.itemSpells).toMatchObject([{ dc: 14, spells: [{ spellId: spell.id, saveDc: 12 }] }]);
  expect(calculated.spells[0].dc).toBe(14);

  const suggest = async () =>
    (await send("get", `/effects/suggestions/${pc}${scope}`, undefined, player.token).expect(200)).body as EffectSuggestion[];
  const held = [{ effect: { kind: "spell", id: spell.id }, snapshot: { saves: [{ ability: "wis", dc: 12 }] } }];
  expect(await suggest()).toMatchObject(held);
  await saveSources({ id: "gift", origin: { name: "Gift" }, ability: "wis", spells: [] });
  expect(await suggest()).toMatchObject(held);

  const client = await start();
  const command = { type: "preset", source: 0, effect: { kind: "spell", id: spell.id, revision: 1 }, targets: [targets[1]] } satisfies ApplicationIntent;
  await client.send(effect(command));
  expect((await stored()).effects!.applications[0].snapshot.saves).toMatchObject([{ ability: "wis", dc: 12 }]);

  const hide = (hidden: boolean) => send("put", `/spells/${spell.id}/visibility${scope}`, { scope: "campaign", hidden }).expect(200);
  await hide(true);
  expect(await suggest()).toEqual([]);
  await refuse(client, command);
  await hide(false);
  await saveSources({ id: "gift", origin: { name: "Gift" }, ability: "wis",
    spells: [{ id: "own", name: "Hold Person", spellId: spell.id, level: 2, availability: "alwaysPrepared" }] });
  expect(await suggest()).toMatchObject([{ effect: { kind: "spell", id: spell.id }, snapshot: { saves: [{ ability: "wis", dc: null }] } }]);
  await refuse(client, command);
});

test("Private links stay out of shared replay and invalid variants or recipients cannot apply partially", async () => {
  const { send, scope, createItem, host, start, stored, refuse } = await table();
  const item = await createItem("Unseen relic");
  const secret = "Secret relic rules";
  const preset = { name: "Mark", description: secret, reference: secret,
    sources: [{ candidateId: `local:item:${item.id}`, reference: secret }],
    variants: [{ key: "glow", name: "Glow", rules: { reference: secret, conditions: [{ name: "blinded" }] } },
      { key: "drain", name: "Drain", rules: { conditions: [{ name: "exhaustion" }] } },
      { key: "absent", name: "Absent", rules: { duration: { kind: "nextTurn", anchor: { instanceId: 99 }, boundary: "end" } } }],
  } satisfies EffectPreset;
  const { id } = (await send("post", "/effects" + scope, preset).expect(201)).body as LibraryEffect;
  const client = await start();
  const command = { type: "preset", source: "environment", effect: { kind: "library", id, revision: 2 }, variantKey: "glow", targets } satisfies ApplicationIntent;
  await refuse(client, { ...command, revision: 1 });
  await send("put", `/effects/${id}/share${scope}`, { revision: 1, campaign: true, characterIds: [] }).expect(200);
  await send("put", `/items/${item.id}/visibility${scope}`, { scope: "campaign", hidden: true }).expect(200);
  for (const variantKey of ["missing", "drain", "absent"]) await refuse(host, { ...command, variantKey });
  await refuse(client, { ...command, preset });
  await refuse(client, { ...command, targets: [...targets, targets[0]] });
  await refuse(client, { ...command, targets: [...targets, { instanceId: 99 }] });
  await refuse(client, { ...command, targets: [targets[0], { instanceId: 1, overrides: { suppress: ["prone"] } }] });
  await client.send(effect(command));
  await host.send(effect(command));
  const saved = await stored();
  await client.waitForVersion(saved.version);
  expect(saved.effects).toEqual(client.state.effects);
  expect(saved.effects!.applications).toHaveLength(2);
  for (const app of saved.effects!.applications) {
    expect(app.snapshot).toMatchObject({ name: "Mark", conditions: [{ name: "blinded" }], sources: [] });
    expect(JSON.stringify(app)).not.toMatch(/Secret relic|local:item|description|reference|drain/);
  }
});

test("A library preset replaces the named concentration from an older board and refuses once it has changed", async () => {
  const { id, host, start, stored, journal } = await table();
  const presetId = await addSharedEffect(ward);
  const client = await start();
  const hold = { type: "apply", source: 0, preset: { name: "Hold", concentration: true }, targets: targets.slice(1) } as const;
  await host.send(effect(hold));
  const opening = await stored();
  const command = { type: "preset", source: 0, effect: { kind: "library", id: presetId, revision: 1 }, targets: [targets[0]],
    concentration: "replace", replaces: heldConcentration(opening.effects!, 0) } satisfies ApplicationIntent;
  await host.send(damage(1, 1));
  await client.send(effect(command), opening.version);
  const saved = await stored();
  expect(saved.effects!.applications.map(app => app.snapshot.name)).toEqual(["Ward"]);
  const actions = (await journal()).length;
  const ack = await emitWithAck(client.socket, "encounter:request", {
    encounterId: id, baseVersion: opening.version, requestId: crypto.randomUUID(), requestedEvents: [effect(command)],
  });
  expect(ack).toEqual({ success: false, error: "Concentration changed. Choose again." });
  expect(await stored()).toEqual(saved);
  expect(await journal()).toHaveLength(actions);
});

test("A book spell applied by hand follows the slot, is listed only to who can read it, and is enforced only for the GM or a character that has it", async () => {
  const { player, pc, send, scope, sheet, start, host, stored, refuse } = await table();
  const { results } = await import5eToolsSpells([{
    name: "Hex", source: "XPHB", level: 1, school: "E", time: [{ number: 1, unit: "bonus" }],
    range: { type: "point", distance: { type: "feet", amount: 90 } }, components: { v: true, s: true },
    duration: [{ type: "timed", duration: { type: "hour", amount: 1 }, concentration: true }], entries: ["A bad omen."],
  }, {
    name: "Blade Ward", source: "XPHB", level: 0, school: "A", time: [{ number: 1, unit: "action" }], range: { type: "point", distance: { type: "self" } },
    components: { v: true, s: true }, duration: [{ type: "timed", duration: { type: "minute", amount: 1 }, concentration: true }], entries: ["Blows glance off."],
  }]);
  const id = results[0].spellId!, wardId = results[1].spellId!;
  const offers = async (token?: string) => ((await send("get", "/effects" + scope, undefined, token).expect(200)).body as EffectOffer[]).filter(({ kind }) => kind === "spell");
  const listed = await offers(player.token), offered = listed.find(offer => offer.id === id)!, warded = listed.find(offer => offer.id === wardId)!;
  expect(offered).toMatchObject({ kind: "spell", id, source: "XPHB", level: 1, preset: { name: "Hex" } });
  const client = await start();
  const command = { type: "preset", source: 0, effect: { kind: "spell", id, revision: offered.revision }, targets: [targets[1]] } satisfies ApplicationIntent;
  await refuse(client, { ...command, castLevel: 10 });
  // Neither has the spells. A player only tracks one then, and the GM hands it out in full.
  const ward = { ...command, effect: { kind: "spell", id: wardId, revision: warded.revision }, overrides: { concentration: false } } satisfies ApplicationIntent;
  await client.send(effect(command));
  await host.send(effect({ ...command, source: 2, castLevel: 5 }));
  await client.send(effect(ward));
  await host.send(effect({ ...ward, source: 2 }));
  const [mine, higher, tracked, given] = (await stored()).effects!.applications;
  expect(mine).toMatchObject({ preset: command.effect, clock: { remaining: 600 } });
  expect(higher).toMatchObject({ preset: command.effect, clock: { remaining: 14400 } });
  expect(tracked).not.toHaveProperty("cast");
  expect(given).toMatchObject({ preset: ward.effect, cast: { name: "bladeWard", printing: "revised" } });
  const { build, revisions } = await sheet();
  await send("put", `/entities/${pc}/pc-sheet/build${scope}`, { expectedRevision: revisions.build, build: { ...build, spellSources: [
    { id: "book", origin: { name: "Book" }, ability: "cha", spells: [{ id: "own", name: "Blade Ward", spellId: wardId, level: 0, availability: "alwaysPrepared" }] },
  ] } }, player.token).expect(200);
  await client.send(effect(ward));
  expect((await stored()).effects!.applications.at(-1)).toMatchObject({ source: 0, cast: { name: "bladeWard", printing: "revised" } });

  await send("put", `/spells/${id}/visibility${scope}`, { scope: "campaign", hidden: true }).expect(200);
  expect((await offers(player.token)).map(offer => offer.id)).toEqual([wardId]);
  expect((await offers()).map(offer => offer.id)).toContain(id);
  await refuse(client, { ...command, concentration: "replace", replaces: heldConcentration((await stored()).effects!, 0) });
});
