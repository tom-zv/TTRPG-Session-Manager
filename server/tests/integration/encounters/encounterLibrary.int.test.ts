import { expect, test } from "vitest";
import type { CompositionDefinition, CompositionMember, EncounterComposition, StartingEffect } from "shared/DTO/encounterLibrary.js";
import { localEffectCandidate, type LibraryEffect } from "shared/DTO/effects/library.js";
import type { EffectDuration, EffectSave } from "shared/DTO/effects/types.js";
import campaignService from "src/api/campaigns/campaignService.js";
import { loadEncounterEngine } from "src/services/encounters/encounterSystems.js";
import { addEntity, encounterRequest } from "../../fixtures/encounters.js";
import { createCompendium } from "../../support/compendium.js";
import { createCampaign, createGm } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";

const path = "/encounters/library";
const scope = (id: number) => `?campaignId=${id}`;

async function setup() {
  const { gm, player, campaign, send, createEntity, joinParty } = await createCompendium();
  const other = await createCampaign(gm.user);
  const here = scope(campaign.id);
  const there = scope(other.id);
  const member = async (key: string, name: string, role: CompositionMember["role"] = "creature"): Promise<CompositionMember> => {
    const entity = await createEntity(name, { role });
    return { key, templateId: entity.templateId, templateName: name, role };
  };
  const scout = await member("a", "Scout");
  const squad: CompositionDefinition = { kind: "squad", name: "Scouts", members: [scout] };
  const save = async (data: CompositionDefinition, query = here) =>
    (await send("post", path + query, data).expect(201)).body as EncounterComposition;
  const read = async (id: number, query = here) =>
    (await send("get", `${path}/${id}${query}`).expect(200)).body as EncounterComposition;
  return { gm, player, campaign, other, send, member, joinParty, squad, scout, save, read, here, there };
}

test("A mixed template keeps roll policies, explicit zero, separate copies and targeted overrides across edits and duplication", async () => {
  const { campaign, other, here, there, send, member, scout, save, read } = await setup();
  const captain = await member("b", "Captain", "npc");
  const data: CompositionDefinition = {
    kind: "template", name: "North gate", tags: ["ambush", "gate"],
    members: [
      { ...scout, groupKey: "watch", displayName: "Sentry", privateLabel: "Spy", hidden: false, hp: "roll" },
      { ...captain, groupKey: "watch", affiliation: "neutral", hp: 22 },
      { ...scout, key: "c", hidden: true, inReserve: true, initiative: "roll" },
    ],
    groups: [{ key: "watch", name: "Watch", rollerKey: "b", initiative: 0 }],
    effects: [{ type: "manual", name: "Ward", source: { key: "b" }, targets: [
      { key: "a", overrides: { concentration: false, saves: [], reference: null } }, { key: "b" },
    ] }],
  };
  const saved = await save(data);
  const url = `${path}/${saved.id}`;
  expect(await read(saved.id)).toEqual({ ...data, campaignId: campaign.id, revision: 1, id: saved.id, changed: false });
  await send("get", url + there).expect(404);
  const copy = (await send("post", url + "/duplicate" + here,
    { revision: 1, destinationCampaignId: other.id, name: "South gate" }).expect(201)).body as EncounterComposition;
  expect(copy.id).not.toBe(saved.id);
  await send("put", url + here, { revision: 1, patch: { tags: [] } }).expect(200);
  const stale = await send("put", url + here, { revision: 1, patch: { effects: [] } }).expect(409);
  expect(stale.body).toMatchObject({ revision: 2 });
  await send("delete", url + here, { revision: 1 }).expect(409);
  expect(await read(saved.id)).toEqual({ ...saved, revision: 2, tags: [] });
  await send("delete", url + here, { revision: 2 }).expect(204);
  await send("get", url + here).expect(404);
  expect(await read(copy.id, there)).toEqual({ ...saved, name: "South gate", campaignId: other.id, id: copy.id });
});

test("Only portable configuration with local group, roller, source and recipient keys can replace a saved squad", async () => {
  const { here, scout, squad, send, save, read } = await setup();
  const saved = await save(squad);
  const ward = { type: "manual", name: "Ward", source: "manual", targets: [{ key: "a" }] };
  for (const patch of [
    { history: [] }, { members: [{ ...scout, currentHp: 2 }] }, { members: [{ ...scout, instanceId: 0 }] },
    { members: [scout, scout] }, { members: [{ ...scout, groupKey: "lost" }] },
    { groups: [{ key: "x", name: "Band", rollerKey: "a" }] },
    { effects: [{ ...ward, source: { key: "gone" } }] }, { effects: [{ ...ward, targets: [{ key: "gone" }] }] },
    { effects: [{ ...ward, overrides: { pending: [] } }] },
    { effects: [{ ...ward, overrides: { conditions: [{ name: "exhaustion" }] } }] },
    { effects: [{ ...ward, overrides: { duration: { kind: "nextTurn", anchor: { instanceId: 1 }, boundary: "end" } } }] },
  ]) {
    await send("put", `${path}/${saved.id}${here}`, { revision: 1, patch }).expect(400);
  }
  expect(await read(saved.id)).toEqual(saved);
});

const sourceTurn: EffectDuration = { kind: "nextTurn", anchor: "source", boundary: "end" };
const sourceSave: EffectSave = {
  anchor: "source", boundary: "end", ability: "wis", dc: { kind: "fixed", value: 13 },
  onSuccess: "endRecipient", onFailure: "continue",
};

test("Shared and recipient clocks, saves and concentration need a member when they depend on a source", async () => {
  const { here, squad, send, save, read } = await setup();
  const saved = await save(squad);
  const ward: StartingEffect = { type: "manual", name: "Ward", source: "environment", targets: [{ key: "a" }] };
  const rules = { duration: sourceTurn, saves: [sourceSave], concentration: true };
  for (const effect of [
    { ...ward, overrides: { duration: sourceTurn } },
    { ...ward, overrides: { duration: sourceTurn }, targets: [{ key: "a", overrides: { duration: { kind: "manual" } } }] },
    { ...ward, overrides: { saves: [sourceSave] } },
    { ...ward, overrides: { concentration: true } },
    { ...ward, source: "manual", targets: [{ key: "a", overrides: { duration: sourceTurn } }] },
    { ...ward, targets: [{ key: "a", overrides: { saves: [sourceSave] } }] },
    { ...ward, targets: [{ key: "a", overrides: { concentration: true } }] },
    { ...ward, targets: [{ key: "a", overrides: null }] },
  ]) {
    await send("put", `${path}/${saved.id}${here}`, { revision: 1, patch: { effects: [effect] } }).expect(400);
  }
  expect(await read(saved.id)).toEqual(saved);
  const effects = [{ ...ward, source: { key: "a" }, overrides: rules }];
  await send("put", `${path}/${saved.id}${here}`, { revision: 1, patch: { effects } }).expect(200);
  expect(await read(saved.id)).toEqual({ ...saved, revision: 2, effects });
});

test("Every recipient must clear inherited source saves and concentration on an environmental preset", async () => {
  const { here, squad, scout, send, save, read } = await setup();
  const preset = (await send("post", "/effects" + here, {
    name: "Ward", duration: sourceTurn,
    variants: [{ key: "linked", name: "Linked", rules: { saves: [sourceSave], concentration: true } }],
  }).expect(201)).body as LibraryEffect;
  const clear = { concentration: false, saves: [] };
  const ward: StartingEffect = { type: "preset", effect: { kind: "library", id: preset.id, revision: 1 }, variantKey: "linked",
    source: "environment", targets: [{ key: "a", overrides: clear }, { key: "b", overrides: clear }] };
  const data = { ...squad, members: [scout, { ...scout, key: "b" }] };
  await send("post", path + here, { ...data, effects: [ward] }).expect(400);
  expect((await send("get", path + here).expect(200)).body).toEqual([]);
  const portable: StartingEffect = { ...ward, overrides: { duration: { ...sourceTurn, anchor: "target" } } };
  const saved = await save({ ...data, effects: [portable] });
  for (const overrides of [{ concentration: false }, { saves: [] }]) {
    const effects = [{ ...portable, targets: [ward.targets[0], { key: "b", overrides }] }];
    await send("put", `${path}/${saved.id}${here}`, { revision: 1, patch: { effects } }).expect(400);
  }
  expect(await read(saved.id)).toEqual({ ...saved, effects: [portable] });
});

test("Removing a suppressed condition from a recipient also requires clearing its inherited suppression", async () => {
  const { here, squad, send, save, read } = await setup();
  const ward: StartingEffect = { type: "manual", name: "Ward", source: "manual", targets: [{ key: "a" }],
    overrides: { conditions: [{ name: "blinded" }], suppress: ["blinded"] } };
  const saved = await save({ ...squad, effects: [ward] });
  const edit = (effect: StartingEffect) => send("put", `${path}/${saved.id}${here}`,
    { revision: 1, patch: { effects: [effect] } });
  await edit({ ...ward, targets: [{ key: "a", overrides: { conditions: [] } }] }).expect(400);
  expect(await read(saved.id)).toEqual(saved);
  const cleared = { ...ward, targets: [{ key: "a", overrides: { conditions: [], suppress: [] } }] };
  await edit(cleared).expect(200);
  expect(await read(saved.id)).toEqual({ ...saved, revision: 2, effects: [cleared] });
});

test("A GM can repair a rename and see hidden sources, but deassignment hides the whole record even from stale edits", async () => {
  const { player, other, here, there, squad, scout, send, save, read } = await setup();
  const entity = `/entities/${scout.templateId}`;
  await createHttpAgent().get("/api/dnd5e" + path).expect(401);
  await send("post", path + here, squad, player.token).expect(403);
  const saved = await save(squad);
  const url = `${path}/${saved.id}`;
  await send("get", path + here, undefined, player.token).expect(403);
  await send("get", url + here, undefined, player.token).expect(403);
  await send("put", url + here, { revision: 1, patch: { tags: [] } }, player.token).expect(403);
  await send("put", entity + "/visibility" + here, { scope: "campaign", hidden: true }).expect(200);
  expect(await read(saved.id)).toEqual(saved);
  await send("put", entity + here, { data: { name: "Lookout" } }).expect(200);
  expect((await read(saved.id)).changed).toBe(true);
  await send("post", url + "/duplicate" + here, { revision: 1, destinationCampaignId: other.id }).expect(409);
  const members = [{ ...scout, templateName: "Lookout" }];
  await send("put", url + here, { revision: 1, patch: { members } }).expect(200);
  expect((await read(saved.id)).changed).toBe(false);
  await send("put", entity + "/campaigns" + here, { campaignIds: [other.id] }).expect(200);
  expect((await send("get", path + here).expect(200)).body).toEqual([]);
  const absent = await send("get", url + there).expect(404);
  expect((await send("get", url + here).expect(404)).body).toEqual(absent.body);
  await send("put", url + here, { revision: 1, patch: { tags: [] } }).expect(404);
  await send("post", url + "/duplicate" + here, { revision: 2, destinationCampaignId: other.id }).expect(404);
  await send("put", entity + "/campaigns" + there, { campaignIds: null }).expect(200);
  expect(await read(saved.id)).toEqual({ ...saved, revision: 2, members });
});

test("Party enrollment permits one local PC without promoting the PC or reviving a deassigned global definition", async () => {
  const { gm, campaign, other, here, there, member, squad, send, joinParty, save, read } = await setup();
  const pc = await member("hero", "Hero", "pc");
  const party = { ...squad, members: [pc] };
  const global = await save(party, "");
  expect(await read(global.id, there)).toEqual(global);
  await send("put", `/entities/${pc.templateId}/campaigns${here}`, { campaignIds: [other.id] }).expect(200);
  await send("post", path + here, party).expect(404);
  await joinParty(pc.templateId);
  await send("post", path + here, { ...party, members: [pc, { ...pc, key: "twin" }] }).expect(400);
  await send("post", path + here, { ...party, members: [{ ...pc, hp: 9 }] }).expect(400);
  const local = await save(party);
  expect((await send("get", path + here).expect(200)).body).toEqual([local]);
  await send("get", `${path}/${global.id}${there}`).expect(404);
  await send("post", path, party).expect(404);
  await send("post", `${path}/${local.id}/duplicate${here}`, { revision: 1, destinationCampaignId: null }).expect(404);
  await asToken(createHttpAgent().delete(`/api/campaigns/${campaign.id}/party/${pc.templateId}`), gm.token).expect(204);
  await send("get", `${path}/${local.id}${here}`).expect(404);
  await send("put", `${path}/${local.id}${here}`, { revision: 1, patch: { members: squad.members } }).expect(404);
});

test("Preset edits require review and a linked source must still be readable in each destination", async () => {
  const { here, there, other, send, member, squad, save, read } = await setup();
  const source = await member("source", "Secret caster");
  const preset = (await send("post", "/effects" + here, {
    name: "Ward", sources: [{ candidateId: localEffectCandidate("entity", source.templateId) }],
    variants: [{ key: "brief", name: "Brief", rules: { concentration: true } }],
  }).expect(201)).body as LibraryEffect;
  const effect: StartingEffect = { type: "preset", effect: { kind: "library", id: preset.id, revision: 1 }, variantKey: "brief", source: "environment",
    overrides: { concentration: false, reference: null }, targets: [{ key: "a" }] };
  const saved = await save({ ...squad, effects: [effect] });
  const url = `${path}/${saved.id}`;
  await send("get", url + here, undefined, (await createGm()).token).expect(200);
  await send("put", `/effects/${preset.id}${here}`, { revision: 1, patch: { name: "New ward" } }).expect(200);
  expect(await read(saved.id)).toEqual({ ...saved, changed: true });
  await send("put", url + here, { revision: 1, patch: { tags: [] } }).expect(409);
  await send("put", url + here, { revision: 1, patch: { effects: [{ ...effect, effect: { kind: "library", id: preset.id, revision: 2 } }] } }).expect(200);
  const campaigns = `/entities/${source.templateId}/campaigns`;
  await send("put", campaigns + here, { campaignIds: [saved.campaignId] }).expect(200);
  await send("post", url + "/duplicate" + here, { revision: 2, destinationCampaignId: other.id }).expect(404);
  expect((await send("get", path + there).expect(200)).body).toEqual([]);
  await send("put", campaigns + here, { campaignIds: [other.id] }).expect(200);
  await send("get", url + here).expect(404);
  await send("put", url + here, { revision: 2, patch: { effects: [] } }).expect(404);
});

test("Concurrent first note saves have one winner and private text stays out of details, the player board and activity", async () => {
  const { gm, campaign, player, here, there, scout, send } = await setup();
  const created = await send("post", "/encounters", { campaignId: campaign.id, data: { name: "Bridge" } }).expect(201);
  const id = (created.body as { insertId: number }).insertId;
  const note = `${path}/notes/${id}`;
  const read = async () => (await send("get", note + here).expect(200)).body;
  expect(await read()).toEqual({ revision: 0, text: "" });
  const save = (text: string) => send("put", note + here, { revision: 0, text });
  const results = await Promise.all([save("Secret trap"), save("Secret tunnel")]);
  expect(results.map(result => result.status).sort()).toEqual([200, 409]);
  const winner = results.find(result => result.status === 200)!.body;
  expect(winner).toEqual({ revision: 1, text: expect.stringMatching(/^Secret /) });
  expect(results.find(result => result.status === 409)!.body).toMatchObject({ revision: 1 });
  expect(await read()).toEqual(winner);
  await send("get", note + there).expect(404);
  await send("put", note + there, { revision: 1, text: "" }).expect(404);
  await send("get", note + here, undefined, player.token).expect(403);
  await send("put", note + here, { revision: 1, text: "" }, player.token).expect(403);
  const details = `/encounters/${id}/details${here}`;
  await send("get", details, undefined, player.token).expect(403);
  expect((await send("get", details).expect(200)).text).not.toContain("Secret");
  const engine = await loadEncounterEngine(id);
  await engine.dispatch(encounterRequest([addEntity(scout.templateId), { type: "startCombat", values: {} }],
    { encounterId: id }), gm.user);
  const current = await asToken(createHttpAgent().get(`/api/campaigns/${campaign.id}/current-encounter`), player.token).expect(200);
  expect(current.body).toMatchObject({ encounter: { id } });
  expect(current.text).not.toContain("Secret");
  expect((await send("get", `/encounters/${id}/history`, undefined, player.token).expect(200)).text).not.toContain("Secret");
  expect(await read()).toEqual(winner);
  await send("put", note + here, { revision: 1, text: "" }).expect(200);
  await save("stale draft").expect(409);
  expect(await read()).toEqual({ revision: 2, text: "" });
  await campaignService.archiveCampaign(campaign.id);
  await send("get", note + here).expect(404);
  await send("post", path + here, { kind: "squad", name: "Team", members: [scout] }).expect(404);
});
