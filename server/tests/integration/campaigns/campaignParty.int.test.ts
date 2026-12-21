import { describe, expect, test } from "vitest";
import type { CampaignPartyMemberDTO } from "shared/DTO/campaigns/types.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import { asToken, createHttpAgent } from "../../support/http.js";
import { startSocketServer } from "../../support/socket.js";
import { createCampaign, createGm, createPlayer } from "../../support/factories.js";

type Agent = ReturnType<typeof createHttpAgent>;

const stats = {
  ac: 12, hp: 20, speeds: { walk: 30 }, size: "medium", alignment: "neutral",
  abilityScores: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 },
};

async function setup() {
  const http = createHttpAgent();
  const gm = await createGm();
  const [alice, bob] = await Promise.all([createPlayer(), createPlayer()]);
  const create = async (name: string, role: "pc" | "npc" | "creature"): Promise<DnD5eEntityDetails> =>
    ((await asToken(http.post("/api/dnd5e/entities"), gm.token).send({ data: { name, role, ...stats }, placement: { campaignIds: null, hidden: false } }).expect(201)).body as { entity: DnD5eEntityDetails }).entity;
  const assign = (entityId: number, userIds: number[]) =>
    asToken(http.put(`/api/dnd5e/entities/${entityId}/controllers`), gm.token).send({ userIds }).expect(200);

  const bram = await create("Bram", "pc");
  const aria = await create("Aria", "pc");
  const mara = await create("Mara", "npc");
  await assign(bram.templateId, [alice.user.id]);
  await assign(aria.templateId, [bob.user.id]);
  // Alice is on Ashes' roster; Bob runs Aria but is not.
  const ashes = await createCampaign(gm.user, { name: "Ashes", members: [alice.user] });
  const brine = await createCampaign(gm.user, { name: "Brine", members: [alice.user, bob.user] });

  const party = async (campaignId: number, token = gm.token) =>
    ((await asToken(http.get(`/api/campaigns/${campaignId}/party`), token).expect(200)).body as { party: CampaignPartyMemberDTO[] }).party;
  const add = (campaignId: number, entityId: number, token = gm.token) =>
    asToken(http.put(`/api/campaigns/${campaignId}/party/${entityId}`), token);
  const remove = (campaignId: number, entityId: number, token = gm.token) =>
    asToken(http.delete(`/api/campaigns/${campaignId}/party/${entityId}`), token);

  return { http, gm, alice, bob, bram, aria, mara, ashes, brine, party, add, remove };
}

const roster = async (http: Agent, token: string, campaignId: number) =>
  ((await asToken(http.get(`/api/campaigns/${campaignId}/members`), token).expect(200)).body as { members: { userId: number }[] })
    .members.map(member => member.userId);

describe("campaign party", () => {
  test("a GM adds player characters once; the party lists them by name with who runs them and whether they are on the roster", async () => {
    const { alice, bob, bram, aria, ashes, party, add } = await setup();

    await add(ashes.id, bram.templateId).expect(200);
    const answer = await add(ashes.id, aria.templateId).expect(200);
    await add(ashes.id, aria.templateId).expect(200);

    const expected = [
      { entityId: aria.templateId, name: "Aria", controllers: [{ userId: bob.user.id, username: bob.user.username, member: false }] },
      { entityId: bram.templateId, name: "Bram", controllers: [{ userId: alice.user.id, username: alice.user.username, member: true }] },
    ];
    expect((answer.body as { party: CampaignPartyMemberDTO[] }).party).toEqual(expected);
    expect(await party(ashes.id)).toEqual(expected);
  });

  test("each campaign has its own party, and the roster and party change independently", async () => {
    const { http, gm, alice, bram, aria, ashes, brine, party, add, remove } = await setup();
    await add(ashes.id, bram.templateId).expect(200);
    await add(brine.id, aria.templateId).expect(200);

    expect((await party(ashes.id)).map(member => member.name)).toEqual(["Bram"]);
    expect((await party(brine.id)).map(member => member.name)).toEqual(["Aria"]);

    // Removing Bram's player from the roster keeps Bram in the party; his controller is no longer a member.
    await startSocketServer();
    await asToken(http.delete(`/api/campaigns/${ashes.id}/members/${alice.user.id}`), gm.token).expect(204);
    expect(await party(ashes.id)).toEqual([
      { entityId: bram.templateId, name: "Bram", controllers: [{ userId: alice.user.id, username: alice.user.username, member: false }] },
    ]);
    // Removing Bram from the party leaves the roster alone.
    await asToken(http.put(`/api/campaigns/${ashes.id}/members/${alice.user.id}`), gm.token).expect(200);
    await remove(ashes.id, bram.templateId).expect(204);
    expect(await party(ashes.id)).toEqual([]);
    expect(await roster(http, gm.token, ashes.id)).toEqual([alice.user.id]);
    expect((await party(brine.id)).map(member => member.name)).toEqual(["Aria"]);
  });

  test("only an existing player character joins; a character not in the party cannot be removed", async () => {
    const { bram, mara, ashes, party, add, remove } = await setup();

    await add(ashes.id, mara.templateId).expect(400);
    await add(ashes.id, 999_999).expect(404);
    await add(999_999, bram.templateId).expect(404);
    await add(ashes.id, Number.NaN).expect(400);
    await remove(ashes.id, bram.templateId).expect(404);
    expect(await party(ashes.id)).toEqual([]);
  });

  test("a character that stops being a PC leaves the party list and returns when it is a PC again; a deleted one is gone", async () => {
    const { http, gm, bram, aria, ashes, party, add } = await setup();
    await add(ashes.id, bram.templateId).expect(200);
    await add(ashes.id, aria.templateId).expect(200);
    const save = (role: "pc" | "npc") =>
      asToken(http.put(`/api/dnd5e/entities/${bram.templateId}`), gm.token).send({ data: { ...bram, role } }).expect(200);

    await save("npc");
    expect((await party(ashes.id)).map(member => member.name)).toEqual(["Aria"]);
    await save("pc");
    expect((await party(ashes.id)).map(member => member.name)).toEqual(["Aria", "Bram"]);

    await asToken(http.delete(`/api/dnd5e/entities/${aria.templateId}`), gm.token).expect(200);
    expect((await party(ashes.id)).map(member => member.name)).toEqual(["Bram"]);
  });

  test("party administration is GM-only", async () => {
    const { alice, bram, ashes, add, remove, http } = await setup();

    await asToken(http.get(`/api/campaigns/${ashes.id}/party`), alice.token).expect(403);
    await add(ashes.id, bram.templateId, alice.token).expect(403);
    await remove(ashes.id, bram.templateId, alice.token).expect(403);
    expect((await http.get(`/api/campaigns/${ashes.id}/party`)).status).toBe(401);
  });
});
