import type { Socket } from "socket.io-client";
import { afterEach, expect, test, vi } from "vitest";
import type { EncounterReactions } from "shared/DTO/pcSheets/reactions.js";
import type { PcBuild, PcSheet } from "shared/DTO/pcSheets/types.js";
import type { SpellSummary } from "shared/domain/dnd5e/spell.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { acquiredFeatures, actionEntries, catalogCastingTimes, isNamedReaction } from "shared/domain/encounters/dnd5e/pcPlayEntries.js";
import { EncounterSocketEvents, PcSheetSocketEvents } from "shared/sockets/encounters/socketEvents.js";
import campaignService from "src/api/campaigns/campaignService.js";
import encounterModel from "src/api/encounters/encounterModel.js";
import encounterService from "src/api/encounters/encounterService.js";
import { addEntity, damage, encounterRequest } from "../../fixtures/encounters.js";
import { createCampaign, createGm, createPlayer } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";
import { emitWithAck, startSocketServer, waitForEvent } from "../../support/socket.js";

afterEach(() => vi.restoreAllMocks());

const start: DnD5eEncounterEvent = { type: "startCombat", values: {} };

/**
 * Lin (Mira's) and Orin (Sam's) with a captain on a running Ford. Lin knows Shield from two sources, one written by hand
 * without a casting time, a hidden Intercept, a Riposte drawn by its attack, and a second row for a timed attack feature.
 */
async function table() {
  const http = createHttpAgent();
  const [gm, mira, sam, watcher] = [await createGm(), await createPlayer(), await createPlayer(), await createPlayer()];
  const home = await createCampaign(gm.user, { members: [mira.user, sam.user, watcher.user] });
  const away = await createCampaign(gm.user, { members: [mira.user] });
  const scope = `?campaignId=${home.id}`;
  const character = async (name: string, token: string) => ((await asToken(http.post(`/api/dnd5e/entities/mine${scope}`), token).send({
    name, size: "medium", hp: 20, ac: 12, speed: 30, imageUrl: null, abilityScores: { str: 8, dex: 14, con: 12, int: 16, wis: 10, cha: 10 },
  }).expect(201)).body as { entity: DnD5eEntityDetails }).entity.templateId;
  const lin = await character("Lin", mira.token);
  const orin = await character("Orin", sam.token);
  const captain = ((await asToken(http.post("/api/dnd5e/entities"), gm.token).send({
    data: { role: "creature", name: "Captain", hp: 30, actions: [{ name: "Parry", description: "Blocks.", actionType: "reaction" }] },
    placement: { campaignIds: null, hidden: false },
  }).expect(201)).body as { entity: DnD5eEntityDetails }).entity.templateId;
  const catalogSpell = (name: string, hidden: boolean) => asToken(http.post("/api/dnd5e/spells"), gm.token).send({
    name, source: "IRONVALE", level: 1, school: "abjuration", ritual: false, concentration: false, castingTime: "1 reaction",
    castingUnit: "reaction", range: "Self", components: { v: true, s: true, m: false }, materialConsumed: false, cast: { steps: [] }, duration: "1 round",
    description: "A barrier.", classes: [], damageTypes: [], saves: [], conditions: [], aliases: [], placement: { campaignIds: null, hidden },
  }).expect(201);
  await catalogSpell("Shield", false);

  const sheetPath = (id: number, suffix = "", campaignId = home.id) => `/api/dnd5e/entities/${id}/pc-sheet${suffix}?campaignId=${campaignId}`;
  const sheet = async (id: number, token = gm.token) => (await asToken(http.get(sheetPath(id)), token).expect(200)).body as PcSheet;
  const save = async (id: number, change: (build: PcBuild) => object) => {
    const { build, revisions } = await sheet(id);
    const answer = await asToken(http.put(sheetPath(id, "/build")), gm.token)
      .send({ expectedRevision: revisions.build, build: { ...build, ...change(build) } });
    expect(answer).toMatchObject({ status: 200 });
  };
  const feature = (id: string, name: string, patch: object = {}) =>
    ({ id, name, source: { name: "Fighter" }, category: "class", choices: [], paragraphs: [`${name} text.`], ...patch });
  const spell = (id: string, patch: object = {}) => ({ id, name: "Shield", source: "IRONVALE", level: 1, availability: "alwaysPrepared", ...patch });
  await save(lin, build => ({
    features: [
      ...build.features,
      feature("intercept", "Intercept", { timing: "reaction", poolIds: ["dice"] }),
      feature("riposte", "Riposte", { poolIds: ["dice"] }),
      feature("sentinel", "Sentinel", { timing: "reaction" }),
      feature("surge", "Action Surge", { timing: "other" }),
    ],
    pools: [{ id: "dice", label: "Superiority Dice", capacity: 4, source: { name: "Fighter" }, recovery: [{ on: "short", kind: "all" }] }],
    attacks: [
      { id: "riposte-hit", name: "Riposte", timing: "reaction", roll: { kind: "manual", text: "+7" }, damage: [], featureId: "riposte" },
      { id: "sentinel-hit", name: "Sentinel strike", timing: "action", roll: { kind: "manual", text: "+7" }, damage: [], featureId: "sentinel" },
    ],
    spellSources: [
      { id: "wizard", origin: { name: "Wizard" }, spells: [spell("shield")] },
      { id: "ring", origin: { name: "Ring" }, spells: [spell("ring-shield", { details: { castingTime: "1 reaction", range: "Self", components: "V, S", duration: "1 round", paragraphs: [] } }),
        { id: "misty", name: "Misty Step", level: 2, availability: "preparable" }] },
    ],
    playChoices: { actions: { intercept: false } },
  }));
  await save(orin, build => ({ features: [...build.features, feature("parry", "Orin's secret Parry", { timing: "reaction" })] }));

  const sockets = await startSocketServer();
  const id = await encounterService.insertEncounter("dnd5e", {
    system_id: await encounterService.getSystemId("dnd5e"), campaign_id: home.id, name: "Ford", gm_notes: [],
  }, gm.user);
  const gmSocket = await sockets.connect("/encounter", gm.token);
  const join = (socket: Socket) => emitWithAck(socket, "encounter:join", { encounterId: id });
  expect(await join(gmSocket)).toMatchObject({ success: true });
  const act = async (...events: DnD5eEncounterEvent[]) =>
    expect(await emitWithAck(gmSocket, "encounter:request", encounterRequest(events, { encounterId: id }))).toEqual({ success: true });
  // Lin stands on the board twice. One sheet is one entry.
  await act(...[lin, lin, orin, captain].map(addEntity));
  await act(start);
  const request = (token: string, encounterId = id, campaignId = home.id) =>
    asToken(http.get(`/api/dnd5e/encounters/${encounterId}/reactions`), token).query({ campaignId });
  const read = async (token: string) => (await request(token).expect(200)).body as EncounterReactions;
  const enter = async (token: string) => {
    const socket = await sockets.connect("/encounter", token);
    expect(await join(socket)).toMatchObject({ success: true });
    return socket;
  };
  return { http, gm, mira, sam, watcher, home, away, lin, orin, captain, id, act, request, read, sheet, sheetPath, save, spell, catalogSpell, sockets, gmSocket, enter };
}

/** Counts the signal on a socket and keeps what it carried. */
const listen = (socket: Socket) => {
  const heard: unknown[][] = [];
  socket.on(EncounterSocketEvents.REACTIONS_CHANGED, (...payload: unknown[]) => heard.push(payload));
  return heard;
};
const settle = () => new Promise(resolve => { setTimeout(resolve, 250); });

test("names reach the GM and a character's own controller alone, and nothing says that a character was left out", async () => {
  const t = await table();
  const gm = await t.read(t.gm.token);
  expect(gm.characters.map(({ entityId, reactions }) => [entityId, reactions.map(({ name }) => name)])).toEqual([
    [t.lin, ["Riposte", "Shield", "Shield", "Intercept", "Sentinel"]], [t.orin, ["Orin's secret Parry"]],
  ]);
  expect(gm.characters[0].reactions).toEqual([
    { key: "riposte-hit", name: "Riposte", shown: true, costs: ["Superiority Dice"] },
    { key: "spell:wizard:shield", name: "Shield", shown: true, costs: ["Level 1 slot"] },
    { key: "spell:ring:ring-shield", name: "Shield", shown: true, costs: ["Level 1 slot"] },
    { key: "intercept", name: "Intercept", shown: false, costs: ["Superiority Dice"] },
    { key: "sentinel", name: "Sentinel", shown: true, costs: [] },
  ]);

  expect(await t.read(t.mira.token)).toEqual({ characters: [gm.characters[0]] });
  expect(await t.read(t.sam.token)).toEqual({ characters: [gm.characters[1]] });
  expect((await t.request(t.watcher.token).expect(200)).text).toBe('{"characters":[]}');
});

test("the names are the reaction rows Play draws for the same sheet", async () => {
  const t = await table();
  // Only the catalog says that this one is a reaction, and only the GM may read it there.
  await t.catalogSpell("Umbral Riposte", true);
  await t.save(t.lin, ({ spellSources }) => ({ spellSources: spellSources.map(source => source.id === "wizard"
    ? { ...source, spells: [...source.spells, t.spell("umbral", { name: "Umbral Riposte" })] } : source) }));
  for (const [{ token }, count] of [[t.gm, 6], [t.mira, 5]] as const) {
    const sheet = await t.sheet(t.lin, token);
    const index = (await asToken(t.http.get("/api/dnd5e/spells"), token).query({ campaignId: t.home.id }).expect(200)).body as { spells: SpellSummary[] };
    const rows = actionEntries(sheet, acquiredFeatures(sheet.build.features, sheet.legacyFeatures), catalogCastingTimes(index.spells))
      .filter(isNamedReaction);
    const { characters: [lin] } = await t.read(token);
    expect(lin.reactions.map(({ key, name, shown }) => ({ key, name, shown })))
      .toEqual(rows.map(({ key, label, shown }) => ({ key, name: label, shown })));
    expect(rows).toHaveLength(count);
  }
});

test("another campaign, another fight, a removed member and a lost controller read nothing", async () => {
  const t = await table();
  const { body } = await t.request(t.mira.token, t.id, t.away.id).expect(404);
  expect(JSON.stringify(body)).not.toMatch(/Shield|Lin|Riposte/);
  await t.request(t.gm.token, t.id, t.away.id).expect(404);
  const prep = await encounterService.insertEncounter("dnd5e", {
    system_id: await encounterService.getSystemId("dnd5e"), campaign_id: t.home.id, name: "Later", gm_notes: [],
  }, t.gm.user);
  await t.request(t.mira.token, prep).expect(404);
  await t.request(t.gm.token, prep).expect(200, { characters: [] });

  await campaignService.removePartyMember(t.home.id, t.orin);
  expect(await t.read(t.sam.token)).toEqual({ characters: [] });
  await asToken(t.http.put(`/api/dnd5e/entities/${t.lin}/controllers`), t.gm.token).send({ userIds: [t.sam.user.id] }).expect(200);
  expect(await t.read(t.mira.token)).toEqual({ characters: [] });
  expect((await t.read(t.sam.token)).characters.map(({ entityId }) => entityId)).toEqual([t.lin]);
  await campaignService.removeMember(t.home.id, t.sam.user.id);
  await t.request(t.sam.token).expect(404);
});

test("a grant that ends while the names are read keeps them back", async () => {
  const t = await table();
  const details = encounterModel.getEncounterDetailsById;
  vi.spyOn(encounterModel, "getEncounterDetailsById").mockImplementationOnce(async (...args) => {
    // The read's snapshot is open already, so only the second look can see this.
    await asToken(t.http.put(`/api/dnd5e/entities/${t.lin}/controllers`), t.gm.token).send({ userIds: [] }).expect(200);
    return details(...args);
  });
  expect(await t.read(t.mira.token)).toEqual({ characters: [] });
});

test("a saved sheet tells its readers without content, and still wakes the watches of the open sheets", async () => {
  const t = await table();
  const [mira, sam, watcher] = [await t.enter(t.mira.token), await t.enter(t.sam.token), await t.enter(t.watcher.token)];
  const [gmHeard, miraHeard, samHeard, watcherHeard] = [t.gmSocket, mira, sam, watcher].map(listen);
  expect(await emitWithAck(mira, PcSheetSocketEvents.WATCH, { watchId: "lin", campaignId: t.home.id, entityId: t.lin })).toEqual({ success: true });

  const watched = waitForEvent(mira, PcSheetSocketEvents.CHANGED);
  const told = waitForEvent(mira, EncounterSocketEvents.REACTIONS_CHANGED);
  await t.save(t.lin, () => ({ playChoices: {} }));
  expect(await watched).toEqual([{ reason: "sheet" }]);
  expect(await told).toEqual([]);
  await settle();
  expect([gmHeard, miraHeard, samHeard, watcherHeard]).toEqual([[[]], [[]], [], []]);

  // Preparing a spell changes the names and reaches no template signal.
  const { revisions } = await t.sheet(t.lin);
  await asToken(t.http.post(t.sheetPath(t.lin, "/commands")), t.mira.token)
    .send({ kind: "setPrepared", sourceId: "ring", spellId: "misty", prepared: true, expected: { build: revisions.build, play: revisions.play } }).expect(200);
  await settle();
  expect([gmHeard.length, miraHeard.length, samHeard.length, watcherHeard.length]).toEqual([2, 2, 0, 0]);
});

test("a hit alone tells nobody, and a controller whose access ended is told once more", async () => {
  const t = await table();
  const [mira, sam] = [await t.enter(t.mira.token), await t.enter(t.sam.token)];
  const [gmHeard, miraHeard, samHeard] = [t.gmSocket, mira, sam].map(listen);
  await t.act(damage(0, 5));
  await settle();
  expect([gmHeard, miraHeard, samHeard]).toEqual([[], [], []]);

  await campaignService.removePartyMember(t.home.id, t.orin);
  await settle();
  expect([gmHeard.length, miraHeard.length, samHeard.length]).toEqual([1, 0, 1]);
  await campaignService.addPartyMember(t.home.id, t.orin);
  await settle();
  expect([gmHeard.length, miraHeard.length, samHeard.length]).toEqual([2, 0, 2]);
  await campaignService.removeMember(t.home.id, t.mira.user.id);
  await settle();
  expect([gmHeard.length, miraHeard.length, samHeard.length]).toEqual([2, 1, 2]);
});
