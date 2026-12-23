import { confirmation } from "../../fixtures/lifecycle.js";
import type { RowDataPacket } from "mysql2";
import { afterEach, expect, test, vi } from "vitest";
import type { Item } from "shared/domain/dnd5e/item.js";
import type { DamagePreview } from "shared/domain/encounters/dnd5e/combat/damagePreview.js";
import { reviewDamage, type DamageHit } from "shared/domain/encounters/dnd5e/combat/damageReview.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import campaignService from "src/api/campaigns/campaignService.js";
import { lockCampaignAndCurrentEncounter } from "src/api/campaigns/currentEncounterModel.js";
import snapshots from "src/api/encounters/dnd5e/dnd5eEncounterSnapshotsModel.js";
import encounterModel from "src/api/encounters/encounterModel.js";
import encounterService from "src/api/encounters/encounterService.js";
import { corePool, dnd5ePool, withTransaction } from "src/db.js";
import { loadEncounterEngine } from "src/services/encounters/encounterSystems.js";
import { addEntity, damage, encounterRequest } from "../../fixtures/encounters.js";
import { createCampaign, createGm, createPlayer } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";

afterEach(() => vi.restoreAllMocks());

const NOTE = "from nonmagical attacks while in dim light or darkness";
const start: DnD5eEncounterEvent = { type: "startCombat", values: {} };
const reset: DnD5eEncounterEvent = { type: "resetEncounter", values: {} };
const hidden = (targetId: number, value: boolean): DnD5eEncounterEvent => ({ type: "setHidden", values: { targetId, hidden: value } });

const LIN = 0, ORIN = 1, SKELETON = 2, SHADED = 3, SUNLIT = 4, SCOUT = 5, RESERVE = 6, MISSING = 99;

/** A running Ford: Lin (Mira's, wearing a ring of fire resistance), Orin (Sam's), a skeleton, two mastiffs, a scout and a mastiff in reserve. */
async function table() {
  const http = createHttpAgent();
  const gm = await createGm();
  const mira = await createPlayer();
  const sam = await createPlayer();
  const watcher = await createPlayer();
  const home = await createCampaign(gm.user, { members: [mira.user, sam.user, watcher.user] });
  const away = await createCampaign(gm.user, { members: [mira.user] });
  const scope = `?campaignId=${home.id}`;
  const created = (response: { body: unknown }) => (response.body as { entity: DnD5eEntityDetails }).entity.templateId;
  const character = async (name: string, token: string) => created(await asToken(http.post(`/api/dnd5e/entities/mine${scope}`), token).send({
    name, size: "medium", hp: 20, ac: 12, speed: 30, imageUrl: null, abilityScores: { str: 8, dex: 14, con: 12, int: 16, wis: 10, cha: 10 },
  }).expect(201));
  const creature = async (data: Partial<DnD5eEntityDetails>) => created(await asToken(http.post("/api/dnd5e/entities"), gm.token)
    .send({ data: { role: "creature", hp: 30, ...data }, placement: { campaignIds: null, hidden: false } }).expect(201));
  const edit = (id: number, data: Partial<DnD5eEntityDetails>) =>
    asToken(http.put(`/api/dnd5e/entities/${id}${scope}`), gm.token).send({ data }).expect(200);

  const lin = await character("Lin", mira.token);
  const orin = await character("Orin", sam.token);
  const skeleton = await creature({ name: "Skeleton", vulnerabilities: [{ damageType: "bludgeoning" }], immunities: [{ damageType: "poison" }] });
  const mastiff = await creature({ name: "Shadow Mastiff", resistances: [{ damageType: "bludgeoning", conditionNote: NOTE }] });
  const scout = await creature({ name: "Scout" });
  const { item } = (await asToken(http.post("/api/dnd5e/items"), gm.token).send({
    name: "Ring of Fire Resistance", source: "HB", category: "ring", rarity: "rare", requiresAttunement: false, aliases: [],
    details: { effects: [{ kind: "defense", mode: "resist", value: "fire" }] }, placement: { campaignIds: null, hidden: false },
  }).expect(201)).body as { item: Item };
  const wear = (equipped: boolean) => asToken(http.put(`/api/dnd5e/entities/${lin}/inventory${scope}`), mira.token)
    .send({ items: [{ name: "Grandmother's ring", quantity: 1, itemId: item.id, equipped }] }).expect(200);
  await wear(true);

  const systemId = await encounterService.getSystemId("dnd5e");
  const board = (campaignId = home.id) => encounterService.insertEncounter("dnd5e", {
    system_id: systemId, campaign_id: campaignId, name: "Ford", gm_notes: [],
  }, gm.user);
  const apply = async (encounterId: number, ...events: DnD5eEncounterEvent[]) => {
    const engine = await loadEncounterEngine(encounterId);
    return engine.dispatch(encounterRequest(events, { encounterId, baseVersion: engine.snapshot().version }), gm.user);
  };
  const id = await board();
  const act = (...events: DnD5eEncounterEvent[]) => apply(id, ...events);
  const { version } = await act(...[lin, orin, skeleton, mastiff, mastiff, scout].map(addEntity));
  await act({ type: "roster", values: { expectedVersion: version, command: { type: "add", templateId: mastiff, inReserve: true } } });

  const request = (token: string, query: object = {}, encounterId = id) =>
    asToken(http.get(`/api/dnd5e/encounters/${encounterId}/damage-preview`), token)
      .query({ campaignId: home.id, sourceId: "none", targetIds: String(SCOUT), ...query });
  const read = async (token: string, targetIds: number[], sourceId: number | "none" = "none") =>
    (await request(token, { targetIds: targetIds.join(","), sourceId }).expect(200)).body as DamagePreview;
  const stored = async () => {
    const [runs] = await dnd5ePool.query<RowDataPacket[]>("SELECT * FROM encounter_action_runs WHERE encounter_id = ?", [id]);
    const [actions] = await dnd5ePool.query<RowDataPacket[]>("SELECT operation_id FROM encounter_actions WHERE encounter_id = ?", [id]);
    const [bound] = await dnd5ePool.query<RowDataPacket[]>("SELECT * FROM pc_sheets WHERE entity_id IN (?)", [[lin, orin]]);
    return { runs, actions, bound, state: await snapshots.getSnapshot(id) };
  };
  return { http, gm, mira, sam, watcher, home, away, lin, orin, skeleton, mastiff, scout, id, board, apply, act, edit, wear, request, read, stored };
}

/** Run `during` once the next preview has its snapshot open, before it reads anything. */
function interruptRead(during: () => Promise<unknown>) {
  const getDetails = encounterModel.getEncounterDetailsById;
  vi.spyOn(encounterModel, "getEncounterDetailsById").mockImplementationOnce(async (...args) => {
    await during();
    return getDetails(...args);
  });
}

/** What an editor builds from one previewed recipient. */
const hitOn = ({ source, recipients }: DamagePreview, index: number, amount = 11): DamageHit => ({
  source, ...recipients[index], mode: "rolled", share: "full", portions: [{ amount, damageType: "bludgeoning" }],
});

test("the GM rules on two mastiffs separately, and a preview after their defenses change makes the earlier ruling stale", async () => {
  const t = await table();
  await t.act(start);
  const before = await t.stored();
  const preview = await t.read(t.gm.token, [SHADED, SKELETON, SUNLIT], LIN);
  const mastiff = [{ damageType: "bludgeoning", kind: "resistance", conditionNote: NOTE }];
  expect(preview).toEqual({
    encounterId: t.id, runId: before.runs[0].run_id, version: before.state!.version,
    source: { instanceId: LIN, templateId: t.lin },
    recipients: [
      { recipient: { instanceId: SHADED, templateId: t.mastiff }, facts: { targetId: SHADED, status: "known", defenses: mastiff } },
      { recipient: { instanceId: SKELETON, templateId: t.skeleton }, facts: { targetId: SKELETON, status: "known", defenses: [
        { damageType: "poison", kind: "immunity" }, { damageType: "bludgeoning", kind: "vulnerability" },
      ] } },
      { recipient: { instanceId: SUNLIT, templateId: t.mastiff }, facts: { targetId: SUNLIT, status: "known", defenses: mastiff } },
    ],
  });
  expect(await t.stored()).toEqual(before);

  const [shaded, skeleton, sunlit] = [0, 1, 2].map(index => hitOn(preview, index));
  const rule = (hit: DamageHit, outcome: "resistance" | "none", current = hit) =>
    reviewDamage({ hit, rulings: [{ damageType: "bludgeoning", outcome }] }, current);
  expect(reviewDamage({ hit: shaded }, shaded)).toMatchObject({ status: "pending", questions: [{ rules: mastiff }] });
  expect([rule(shaded, "resistance"), reviewDamage({ hit: skeleton }, skeleton), rule(sunlit, "none")])
    .toMatchObject([{ amount: 5 }, { amount: 22 }, { amount: 11 }]);

  await t.edit(t.mastiff, { resistances: [{ damageType: "bludgeoning" }] });
  const fresh = await t.read(t.gm.token, [SHADED, SKELETON, SUNLIT], LIN);
  // The board did not move, so only the facts tell the two apart.
  expect(fresh.version).toBe(preview.version);
  expect(rule(shaded, "resistance", hitOn(fresh, 0))).toEqual({ targetId: SHADED, status: "stale" });
  expect(reviewDamage({ hit: skeleton }, hitOn(fresh, 1))).toMatchObject({ amount: 22 });
});

test("a player gets their own character's rules with its gear, and one answer for everyone else whatever they resist", async () => {
  const t = await table();
  await t.act(start, { type: "updateEncounterSettings", values: { patch: { visibility: { monsterHp: "exact" } } } });
  const targets = [LIN, ORIN, SHADED, SCOUT];
  const query = { targetIds: targets.join(","), sourceId: String(LIN) };
  const templates = [t.lin, t.orin, t.mastiff, t.scout];
  const answer = async (token: string) => {
    const response = await t.request(token, query).expect(200);
    return { text: response.text, body: response.body as DamagePreview };
  };
  const fire = { targetId: LIN, status: "known", defenses: [{ damageType: "fire", kind: "resistance" }] };
  const settled = (instanceId: number) =>
    ({ recipient: { instanceId, templateId: templates[targets.indexOf(instanceId)] }, facts: { targetId: instanceId, status: "settled" } });

  const mira = await answer(t.mira.token);
  expect(mira.body.source).toEqual({ instanceId: LIN, templateId: t.lin });
  expect(mira.body.recipients).toEqual([{ recipient: { instanceId: LIN, templateId: t.lin }, facts: fire }, ...[ORIN, SHADED, SCOUT].map(settled)]);
  const sam = await answer(t.sam.token);
  expect(sam.body.recipients.map(({ facts }) => facts.status)).toEqual(["settled", "known", "settled", "settled"]);

  // Trading defenses between the two creatures changes nothing a player receives.
  await t.edit(t.mastiff, { resistances: [] });
  await t.edit(t.scout, { immunities: [{ damageType: "fire", conditionNote: NOTE }] });
  expect((await answer(t.mira.token)).text).toBe(mira.text);

  await t.wear(false);
  expect((await answer(t.sam.token)).text).toBe(sam.text);
  expect((await t.read(t.mira.token, [LIN])).recipients[0].facts).toEqual({ ...fire, defenses: [] });

  // Control alone is not sheet access.
  await corePool.execute("DELETE FROM core.campaign_party WHERE campaign_id = ? AND entity_id = ?", [t.home.id, t.lin]);
  expect((await t.read(t.mira.token, [LIN])).recipients).toEqual([settled(LIN)]);
});

test("only a GM, or a member with a combatant in play on the current running board, can preview", async () => {
  const t = await table();
  await t.request(t.gm.token).expect(409);
  await t.request(t.mira.token).expect(404);
  await t.act(start);
  await t.http.get(`/api/dnd5e/encounters/${t.id}/damage-preview?campaignId=${t.home.id}&sourceId=none&targetIds=${SCOUT}`).expect(401);
  expect((await t.read(t.mira.token, [SCOUT])).encounterId).toBe(t.id);
  await t.request(t.watcher.token).expect(403);
  await t.request((await createPlayer()).token).expect(404);
  for (const token of [t.gm.token, t.mira.token]) {
    await t.request(token, { campaignId: t.away.id }).expect(404);
    await t.request(token, {}, t.id + 1000).expect(404);
  }

  await t.act(hidden(LIN, true));
  await t.request(t.mira.token).expect(403);
  await t.act(hidden(LIN, false), { type: "moveToGrave", values: { targetId: LIN } });
  await t.request(t.mira.token).expect(403);
  await t.act({ type: "restoreFromGrave", values: { targetId: LIN, hp: 5 } });
  await t.request(t.mira.token).expect(200);

  // Another fight becomes current. The GM can still work on the first.
  await t.apply(await t.board(), addEntity(t.scout), start);
  await t.request(t.mira.token).expect(404);
  await t.request(t.gm.token).expect(200);
  await t.act({ type: "endCombat", values: {} });
  await t.request(t.gm.token).expect(409);
  await campaignService.archiveCampaign(t.home.id);
  await t.request(t.gm.token).expect(404);
});

test("a target or source the viewer cannot use refuses the whole hit without saying why", async () => {
  const t = await table();
  await t.act(start, hidden(SHADED, true), { type: "moveToGrave", values: { targetId: SKELETON } });
  const refusals = async (token: string, key: "sourceId" | "targetIds", ids: number[]) => new Set(await Promise.all(ids.map(async id =>
    (await t.request(token, { [key]: key === "targetIds" ? `${SCOUT},${id}` : String(id) }).expect(409)).text)));

  expect((await refusals(t.mira.token, "targetIds", [SHADED, RESERVE, SKELETON, MISSING])).size).toBe(1);
  expect((await refusals(t.gm.token, "targetIds", [RESERVE, MISSING])).size).toBe(1);
  expect((await refusals(t.mira.token, "sourceId", [SHADED, RESERVE, MISSING])).size).toBe(1);
  await refusals(t.gm.token, "sourceId", [MISSING]);

  expect((await t.read(t.gm.token, [SHADED, SKELETON], SHADED)).recipients.map(({ facts }) => facts.status)).toEqual(["known", "known"]);
  // A buried source can still have a lasting effect, and a player need not control the source.
  expect((await t.read(t.mira.token, [SCOUT], SKELETON)).source).toEqual({ instanceId: SKELETON, templateId: t.skeleton });
  expect((await t.read(t.mira.token, [SCOUT])).source).toBeNull();
});

test("a malformed request is refused before anything is read", async () => {
  const t = await table();
  await t.act(start);
  const many = Array.from({ length: 501 }, (_, index) => index).join(",");
  const lists: unknown[] = ["", "5,", "5,5", "5,05", "-1", "1.5", "x", " 5", "9".repeat(16), many, ["4", "5"], undefined];
  const queries = [
    ...lists.map(targetIds => ({ targetIds })),
    ...["", "null", "-1", ["0", "1"], undefined].map(sourceId => ({ sourceId })),
    ...["", "0", undefined].map(campaignId => ({ campaignId })),
  ];
  for (const query of queries) expect({ query, status: (await t.request(t.gm.token, query)).status }).toEqual({ query, status: 400 });
  await asToken(t.http.get(`/api/pf2e/encounters/${t.id}/damage-preview?campaignId=${t.home.id}&sourceId=none&targetIds=5`), t.gm.token).expect(400);
});

test("each fight has its own run, and an older fight without one stays without one", async () => {
  const t = await table();
  await t.act(start);
  const first = await t.read(t.mira.token, [SCOUT]);
  await t.act(reset, start);
  const second = await t.read(t.mira.token, [SCOUT]);
  expect(second.recipients).toEqual(first.recipients);
  expect(second.runId).not.toBe(first.runId);

  await dnd5ePool.execute("DELETE FROM encounter_action_runs WHERE encounter_id = ?", [t.id]);
  expect((await t.read(t.mira.token, [SCOUT])).runId).toBeNull();
  expect((await t.stored()).runs).toEqual([]);
  await t.act(damage(SCOUT, 1));
  expect((await t.read(t.mira.token, [SCOUT])).runId).toBe((await t.stored()).runs[0].run_id);
});

test.each([
  ["another fight starts", "mira", 404],
  ["the viewer leaves the campaign", "mira", 404],
  ["the campaign is archived", "gm", 404],
  ["combat is reset", "gm", 409],
  ["combat is reset and started again", "gm", 409],
  ["the encounter is deleted", "gm", 404],
] as const)("a preview is refused when %s while it is read", async (change, who, status) => {
  const t = await table();
  await t.act(start);
  const other = await t.board();
  const during = {
    "another fight starts": () => t.apply(other, addEntity(t.scout), start),
    "the viewer leaves the campaign": () => campaignService.removeMember(t.home.id, t.mira.user.id),
    "the campaign is archived": () => campaignService.archiveCampaign(t.home.id),
    "combat is reset": () => t.act(reset),
    "combat is reset and started again": () => t.act(reset, start),
    "the encounter is deleted": async () => encounterService.deleteEncounter(t.id, await confirmation(t.id, "deleteEncounter")),
  }[change];
  interruptRead(during);
  const response = await t.request(t[who].token);
  expect(response.status).toBe(status);
  expect(response.body).toEqual({ message: expect.any(String) as string });
});

test.each([
  ["Lin leaves the party", 409, [200, "settled", "settled"]],
  ["Mira loses Lin but still runs Orin", 409, [200, "settled", "settled"]],
  ["Mira loses her last character", 403, [403]],
  ["Lin is hidden while Mira still runs Orin", 409, [409]],
] as const)("Lin's rules are withheld when %s while they are read", async (change, status, fresh) => {
  const t = await table();
  const run = (entityId: number, ...accounts: (typeof t.mira)[]) =>
    asToken(t.http.put(`/api/dnd5e/entities/${entityId}/controllers`), t.gm.token).send({ userIds: accounts.map(({ user }) => user.id) }).expect(200);
  await t.act(start);
  if (change.includes("Orin")) await run(t.orin, t.sam, t.mira);
  const before = await t.read(t.mira.token, [LIN, SCOUT]);
  expect(before.recipients[0].facts.status).toBe("known");

  interruptRead(() => {
    switch (change) {
      case "Lin leaves the party": return campaignService.removePartyMember(t.home.id, t.lin);
      case "Lin is hidden while Mira still runs Orin": return t.act(hidden(LIN, true));
      default: return run(t.lin);
    }
  });
  const response = await t.request(t.mira.token, { targetIds: `${LIN},${SCOUT}` });
  expect(response.body).toEqual({ message: expect.any(String) as string });
  expect(response.status).toBe(status);

  const now = await t.request(t.mira.token, { targetIds: `${LIN},${SCOUT}` });
  const { version, runId, recipients = [] } = now.body as Partial<DamagePreview>;
  expect([now.status, ...recipients.map(({ facts }) => facts.status)]).toEqual(fresh);
  expect(await t.stored()).toMatchObject({ runs: [{ run_id: before.runId }] });
  expect([undefined, before.version]).toContain(version);
  expect([undefined, before.runId]).toContain(runId);
});

test("a hit on Lin, or a change to a character whose rules were not read, does not refuse her player's preview", async () => {
  const t = await table();
  await t.act(start);
  const before = await t.read(t.mira.token, [LIN, ORIN]);
  interruptRead(async () => {
    await t.act(damage(LIN, 4));
    await campaignService.removePartyMember(t.home.id, t.orin);
  });
  expect(await t.read(t.mira.token, [LIN, ORIN])).toEqual(before);
  expect((await t.read(t.mira.token, [LIN, ORIN])).version).toBe(before.version + 1);
});

test("a preview does not wait for a commit holding the campaign, its members, its board and its characters", async () => {
  const t = await table();
  await t.act(start);
  await withTransaction(corePool, async db => {
    await lockCampaignAndCurrentEncounter(db, t.home.id);
    await db.execute("SELECT id FROM dnd5e.entities WHERE id IN (?, ?) FOR UPDATE", [t.lin, t.scout]);
    await db.execute("SELECT encounter_id FROM dnd5e.encounter_snapshots WHERE encounter_id = ? FOR UPDATE", [t.id]);
    for (const table of ["campaign_members", "campaign_party"]) {
      await db.execute(`SELECT * FROM core.${table} WHERE campaign_id = ? FOR UPDATE`, [t.home.id]);
    }
    await db.execute("SELECT * FROM core.user_entities WHERE entity_id = ? FOR UPDATE", [t.lin]);
    expect((await t.read(t.mira.token, [LIN, SCOUT])).recipients.map(({ facts }) => facts.status)).toEqual(["known", "settled"]);
  });
});
