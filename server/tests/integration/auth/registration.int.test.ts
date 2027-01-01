import type { RowDataPacket } from "mysql2";
import type { Response } from "supertest";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { CreatedInvitationResponse } from "shared/DTO/campaigns/types.js";
import { corePool } from "../../../src/db.js";
import invitationModel from "../../../src/api/campaigns/invitationModel.js";
import { registerUser } from "../../../src/api/auth/authService.js";
import { createCampaign, createGm, createInvitation, createPlayer } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";
import { startSocketServer } from "../../support/socket.js";

afterEach(() => { vi.restoreAllMocks(); });

const REFUSED = { message: "This invitation is no longer valid. Ask your GM for a new one." };
const DAY = 86_400_000;

let agent: ReturnType<typeof createHttpAgent>;
let gm: Awaited<ReturnType<typeof createGm>>;
let campaign: Awaited<ReturnType<typeof createCampaign>>;
beforeEach(async () => {
  agent = createHttpAgent();
  gm = await createGm();
  campaign = await createCampaign(gm.user);
});

const account = (username: string) => ({ username, password: "test-password", email: "player@example.test" });
const register = (username: string, invitation?: unknown, extra: object = {}) =>
  agent.post("/api/auth/register").send({ ...account(username), invitation, ...extra });
const asGm = {
  open: async () => (await asToken(agent.get(`/api/campaigns/${campaign.id}/invitations`), gm.token).expect(200)).body.invitations as { id: number }[],
  create: async () => (await asToken(agent.post(`/api/campaigns/${campaign.id}/invitations`), gm.token).expect(201)).body as CreatedInvitationResponse,
  memberNames: async () => ((await asToken(agent.get(`/api/campaigns/${campaign.id}/members`), gm.token).expect(200)).body
    .members as { username: string }[]).map(member => member.username),
};
const usersNamed = async (...names: string[]) => (await corePool.query<RowDataPacket[]>(
  "SELECT username FROM core.users WHERE username IN (?)", [names]))[0].length;

/**
 * Sends the requests while the campaign's row is held, so each passes its first check and waits before the
 * second. `change` then runs, and all go on at once.
 */
async function sentBeforeSecondCheck(requests: PromiseLike<Response>[], change?: [sql: string, id: number]) {
  const holder = await corePool.getConnection();
  try {
    await holder.beginTransaction();
    await holder.execute("SELECT id FROM core.campaigns WHERE id = ? FOR UPDATE", [campaign.id]);
    const answers = Promise.all(requests);
    await vi.waitFor(async () => {
      const [waiting] = await corePool.query<RowDataPacket[]>(
        "SELECT DISTINCT REQUESTING_ENGINE_TRANSACTION_ID FROM performance_schema.data_lock_waits");
      expect(waiting).toHaveLength(requests.length);
    }, { timeout: 4_000 });
    if (change) await holder.execute(change[0], [change[1]]);
    await holder.commit();
    return await answers;
  } finally {
    await holder.rollback();
    holder.release();
  }
}

test("the GM's invitation makes one player, who signs in and stands in that campaign", async () => {
  const { invitation, code, appUrl } = await asGm.create();
  expect(Buffer.from(code, "base64url")).toHaveLength(32);
  expect(Math.abs(Date.parse(invitation.expiresAt) - Date.parse(invitation.createdAt) - 7 * DAY)).toBeLessThan(2 * 3_600_000);
  expect(appUrl).toBeNull();
  expect(await asGm.open()).toEqual([invitation]);
  const [stored] = await corePool.query<RowDataPacket[]>("SELECT * FROM core.invitations");
  expect(JSON.stringify(stored)).not.toContain(code);

  // A submitted role changes nothing.
  const created = await register("new-player", code, { isGM: true }).expect(201);
  expect(created.body.isGm).toBe(false);

  const login = await agent.post("/api/auth/login").send(account("new-player")).expect(200);
  const { token } = login.body.session;
  const mine = await asToken(agent.get("/api/campaigns"), token).expect(200);
  expect(mine.body.campaigns.map((each: { id: number }) => each.id)).toEqual([campaign.id]);
  await asToken(agent.get("/api/users"), token).expect(403);
  expect(await asGm.memberNames()).toEqual(["new-player"]);
  expect(await asGm.open()).toEqual([]);
});

test("two people with one link at once make exactly one account", async () => {
  const code = await createInvitation(gm.user, campaign.id);
  const names = ["first", "second", "third", "fourth"];
  const answers = await sentBeforeSecondCheck(names.map(name => register(name, code)));

  expect(answers.map(answer => answer.status).sort()).toEqual([201, 403, 403, 403]);
  for (const answer of answers.filter(each => each.status === 403)) expect(answer.body).toEqual(REFUSED);
  expect(await usersNamed(...names)).toBe(1);
  expect(await asGm.memberNames()).toHaveLength(1);
});

test("an unknown, used, expired, revoked, archived or missing invitation is one answer, also for a taken name", async () => {
  await startSocketServer(); // The archive tells the players.
  const taken = await createPlayer();
  const used = await createInvitation(gm.user, campaign.id);
  await register("invited", used).expect(201);

  const expired = await asGm.create();
  await corePool.execute("UPDATE core.invitations SET expires_at = CURRENT_TIMESTAMP WHERE id = ?", [expired.invitation.id]);
  const revoked = await asGm.create();
  await asToken(agent.delete(`/api/campaigns/${campaign.id}/invitations/${revoked.invitation.id}`), gm.token).expect(204);
  expect(await asGm.open()).toEqual([]);
  const closed = await createCampaign(gm.user);
  const archived = await createInvitation(gm.user, closed.id);
  await asToken(agent.post(`/api/campaigns/${closed.id}/archive`), gm.token).expect(200);

  for (const code of ["no-such-code", used, expired.code, revoked.code, archived, undefined, "", 7, { a: 1 }]) {
    for (const name of ["stranger", taken.user.username]) {
      const answer = await register(name, code);
      expect([answer.status, answer.body]).toEqual([403, REFUSED]);
    }
  }
  expect(await usersNamed("stranger")).toBe(0);
});

test("an invitation revoked, expired or archived while the password is hashed makes no account", async () => {
  const end: Record<string, (id: number) => [string, number]> = {
    revoked: id => ["DELETE FROM core.invitations WHERE id = ?", id],
    expired: id => ["UPDATE core.invitations SET expires_at = CURRENT_TIMESTAMP WHERE id = ?", id],
    archived: () => ["UPDATE core.campaigns SET archived_at = CURRENT_TIMESTAMP WHERE id = ?", campaign.id],
  };
  for (const [name, change] of Object.entries(end)) {
    const { invitation, code } = await asGm.create();
    const [answer] = await sentBeforeSecondCheck([register(name, code)], change(invitation.id));
    expect([name, answer.status, answer.body]).toEqual([name, 403, REFUSED]);
  }
  expect(await usersNamed(...Object.keys(end))).toBe(0);
});

test("a taken name or a bad field leaves the invitation usable", async () => {
  const taken = await createPlayer();
  const code = await createInvitation(gm.user, campaign.id);
  expect((await register(taken.user.username, code).expect(400)).body.message).toMatch(/already exists/);
  await register("a".repeat(33), code).expect(400);
  await register("no-mail", code, { email: "" }).expect(400);
  expect(await asGm.open()).toHaveLength(1);
  await register("other-name", code).expect(201);
});

test("a database that fails halfway leaves no account and the invitation usable", async () => {
  const code = await createInvitation(gm.user, campaign.id);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(invitationModel, "markUsed").mockRejectedValueOnce(new Error("Connection lost"));
  await register("unlucky", code).expect(500);
  expect(await usersNamed("unlucky")).toBe(0);
  expect(await asGm.memberNames()).toEqual([]);
  await register("unlucky", code).expect(201);
});

test("two links and one name at once make one account, and the other link stays usable", async () => {
  const codes = [await createInvitation(gm.user, campaign.id), await createInvitation(gm.user, campaign.id)];
  const answers = await Promise.all(codes.map(code => register("same-name", code)));
  expect(answers.map(answer => answer.status).sort()).toEqual([201, 400]);
  await register("another-name", codes[answers.findIndex(answer => answer.status === 400)]).expect(201);
});

test("only a GM makes, sees and revokes invitations, and only of the campaign they belong to", async () => {
  await startSocketServer();
  const { invitation } = await asGm.create();
  const member = await createPlayer();
  await asToken(agent.put(`/api/campaigns/${campaign.id}/members/${member.user.id}`), gm.token).expect(200);
  const base = `/api/campaigns/${campaign.id}/invitations`;
  for (const caller of [() => agent.get(base), () => agent.post(base), () => agent.delete(`${base}/${invitation.id}`)]) {
    await asToken(caller(), member.token).expect(403);
    await caller().expect(401);
  }
  const other = await createCampaign(gm.user);
  await asToken(agent.delete(`/api/campaigns/${other.id}/invitations/${invitation.id}`), gm.token).expect(404);
  expect(await asGm.open()).toEqual([invitation]);

  await asToken(agent.post(`/api/campaigns/${campaign.id}/archive`), gm.token).expect(200);
  await asToken(agent.post(base), gm.token).expect(409);
});

test("a new account needs 6 characters without the spaces around them, and a refusal leaves the link usable", async () => {
  const code = await createInvitation(gm.user, campaign.id);
  for (const password of ["12345", "  12345  "]) {
    const { body } = await register("short", code, { password }).expect(400);
    expect(body).toEqual({ message: "Password must be at least 6 characters" });
  }
  await register("short", code, { password: "123456" }).expect(201);
});

test("a script still makes the GM's own account without an invitation", async () => {
  const user = await registerUser({ ...account("script-gm"), isGM: true });
  expect(Boolean(user.is_gm)).toBe(true);
  await agent.post("/api/auth/login").send(account("script-gm")).expect(200);
});
