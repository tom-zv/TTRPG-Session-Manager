import { afterEach, beforeEach, describe, expect, test } from "vitest";
import campaignModel from "../../../src/api/campaigns/campaignModel.js";
import { createCampaign, createGm, createPlayer, factoryPassword } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";
import { closeSocketServers, startSocketServer, waitForEvent } from "../../support/socket.js";

let agent: ReturnType<typeof createHttpAgent>;
beforeEach(() => { agent = createHttpAgent(); });
afterEach(closeSocketServers);

const signIn = (username: string, password: string) => agent.post("/api/auth/login").send({ username, password });
const session = (token: string) => asToken(agent.get("/api/auth/user-session"), token);
const change = (token: string, body: object) => asToken(agent.put("/api/auth/password"), token).send(body);
const reset = (token: string, campaignId: number, userId: number) =>
  asToken(agent.post(`/api/campaigns/${campaignId}/members/${userId}/password-reset`), token);

describe("changing your own password", () => {
  test("the new password signs in, the old one does not, and only this device stays signed in", async () => {
    const { user, token } = await createPlayer();
    const bystander = await createPlayer();
    const other = (await signIn(user.username, factoryPassword).expect(200)).body.session.token as string;
    const server = await startSocketServer();
    const mine = await server.connect("/encounter", token);
    const theirs = await server.connect("/encounter", other);
    const bystanderSocket = await server.connect("/encounter", bystander.token);
    const closed = waitForEvent(theirs, "disconnect");

    // Login trims what it is sent, so a stored space would lock the user out.
    await change(token, { currentPassword: factoryPassword, newPassword: " new-secret " }).expect(204);

    expect(await closed).toContain("io server disconnect");
    await session(other).expect(401);
    await session(token).expect(200);
    await session(bystander.token).expect(200);
    expect([mine.connected, bystanderSocket.connected]).toEqual([true, true]);
    await signIn(user.username, factoryPassword).expect(401);
    await signIn(user.username, "new-secret").expect(200);
  });

  test("a wrong current password changes nothing and signs nobody out", async () => {
    const { user, token } = await createPlayer();
    const other = (await signIn(user.username, factoryPassword).expect(200)).body.session.token as string;

    const refused = await change(token, { currentPassword: "wrong", newPassword: "new-secret" });
    expect(refused.status).toBe(400);

    await session(other).expect(200);
    await signIn(user.username, "new-secret").expect(401);
    await signIn(user.username, factoryPassword).expect(200);
  });

  test("an empty new password and a request without a session are refused", async () => {
    const { user, token } = await createPlayer();
    const empty = await change(token, { currentPassword: factoryPassword, newPassword: "   " });
    const anonymous = await agent.put("/api/auth/password").send({ currentPassword: factoryPassword, newPassword: "new-secret" });
    expect([empty.status, anonymous.status]).toEqual([400, 401]);
    await signIn(user.username, factoryPassword).expect(200);
  });
});

describe("a GM resetting a member's password", () => {
  test("the temporary password replaces the old one and every session of the player ends", async () => {
    const gm = await createGm();
    const { user, token } = await createPlayer();
    const campaign = await createCampaign(gm.user, { members: [user] });
    const server = await startSocketServer();
    const socket = await server.connect("/encounter", token);
    const closed = waitForEvent(socket, "disconnect");

    const { temporaryPassword } = (await reset(gm.token, campaign.id, user.id).expect(200)).body as { temporaryPassword: string };

    expect(await closed).toContain("io server disconnect");
    await session(token).expect(401);
    await session(gm.token).expect(200);
    await signIn(user.username, factoryPassword).expect(401);
    const again = await signIn(user.username, temporaryPassword).expect(200);
    await change(again.body.session.token, { currentPassword: temporaryPassword, newPassword: "my-own" }).expect(204);
    await signIn(user.username, "my-own").expect(200);
  });

  test("players, GM targets, non-members and archived campaigns are refused and keep the password", async () => {
    const gm = await createGm();
    const otherGm = await createGm();
    const player = await createPlayer();
    const outsider = await createPlayer();
    const campaign = await createCampaign(gm.user, { members: [player.user] });
    // The app never admits a GM; a member promoted later keeps the row.
    await campaignModel.addMember(campaign.id, otherGm.user.id);

    const byPlayer = await reset(player.token, campaign.id, player.user.id);
    const ofGm = await reset(gm.token, campaign.id, otherGm.user.id);
    const ofOutsider = await reset(gm.token, campaign.id, outsider.user.id);
    await asToken(agent.post(`/api/campaigns/${campaign.id}/archive`), gm.token).expect(200);
    const archived = await reset(gm.token, campaign.id, player.user.id);
    expect([byPlayer.status, ofGm.status, ofOutsider.status, archived.status]).toEqual([403, 403, 404, 409]);

    for (const account of [player, otherGm, outsider]) {
      await session(account.token).expect(200);
      await signIn(account.user.username, factoryPassword).expect(200);
    }
  });
});
