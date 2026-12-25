import type { RowDataPacket } from "mysql2";
import type { Response } from "supertest";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import authModel from "../../../src/api/auth/authModel.js";
import campaignModel from "../../../src/api/campaigns/campaignModel.js";
import userModel from "../../../src/api/users/userModel.js";
import { corePool } from "../../../src/db.js";
import { createCampaign, createGm, createPlayer, factoryPassword } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";
import { closeSocketServers, startSocketServer, waitForEvent } from "../../support/socket.js";

let agent: ReturnType<typeof createHttpAgent>;
beforeEach(() => { agent = createHttpAgent(); });
afterEach(async () => {
  vi.restoreAllMocks();
  await closeSocketServers();
});

const signIn = (username: string, password: string) => agent.post("/api/auth/login").send({ username, password });
const session = (token: string) => asToken(agent.get("/api/auth/user-session"), token);
const change = (token: string, body: object) => asToken(agent.put("/api/auth/password"), token).send(body);
const reset = (token: string, campaignId: number, userId: number) =>
  asToken(agent.post(`/api/campaigns/${campaignId}/members/${userId}/password-reset`), token);

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

async function sessionTokensOf(userId: number): Promise<string[]> {
  const [rows] = await corePool.query<(RowDataPacket & { token: string })[]>(
    "SELECT token FROM core.sessions WHERE user_id = ?", [userId],
  );
  return rows.map(row => row.token);
}

async function waitForUserRowLockWait(): Promise<void> {
  await vi.waitFor(async () => {
    const [waiting] = await corePool.query<RowDataPacket[]>(
      `SELECT w.REQUESTING_ENGINE_TRANSACTION_ID
       FROM performance_schema.data_lock_waits w
       JOIN performance_schema.data_locks l
         ON l.ENGINE_LOCK_ID = w.REQUESTING_ENGINE_LOCK_ID
       WHERE l.OBJECT_SCHEMA = 'core' AND l.OBJECT_NAME = 'users'`,
    );
    expect(waiting.length).toBeGreaterThan(0);
  }, { timeout: 4_000 });
}

async function signInPausedBeforeLock({ user, runChange }: {
  user: { username: string };
  runChange: () => Promise<string>;
}): Promise<{ refused: Response; newPassword: string }> {
  const verified = deferred();
  const release = deferred();
  let paused = false;
  const pauseOnce = async () => {
    if (paused) return;
    paused = true;
    verified.resolve();
    await release.promise;
  };
  const lockUserById = userModel.lockUserById;
  vi.spyOn(userModel, "lockUserById").mockImplementation(async (...args) => {
    await pauseOnce();
    return lockUserById(...args);
  });
  const createSession = authModel.createSession;
  vi.spyOn(authModel, "createSession").mockImplementation(async (...args) => {
    await pauseOnce();
    return createSession(...args);
  });
  let loginRequest: Promise<Response> | undefined;
  try {
    loginRequest = Promise.resolve(signIn(user.username, factoryPassword));
    await verified.promise;
    const newPassword = await runChange();
    release.resolve();
    return { refused: await loginRequest, newPassword };
  } finally {
    release.resolve();
    await loginRequest?.catch(() => undefined);
  }
}

async function signInHeldAfterInsert({ user, startChange }: {
  user: { username: string };
  startChange: () => Promise<Response>;
}): Promise<{ signedIn: Response; changed: Response }> {
  const inserted = deferred();
  const release = deferred();
  let loginRequest: Promise<Response> | undefined;
  let changeRequest: Promise<Response> | undefined;
  const createSession = authModel.createSession;
  vi.spyOn(authModel, "createSession").mockImplementationOnce(async (...args) => {
    const affectedRows = await createSession(...args);
    inserted.resolve();
    await release.promise;
    return affectedRows;
  });
  try {
    loginRequest = Promise.resolve(signIn(user.username, factoryPassword));
    await inserted.promise;
    changeRequest = startChange();
    await waitForUserRowLockWait();
    release.resolve();
    const [signedIn, changed] = await Promise.all([loginRequest, changeRequest]);
    return { signedIn, changed };
  } finally {
    release.resolve();
    await Promise.allSettled([loginRequest, changeRequest]);
  }
}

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

  test("a sign-in that verified the old password before the change commits is refused", async () => {
    const { user, token } = await createPlayer();
    const { refused, newPassword } = await signInPausedBeforeLock({
      user,
      runChange: async () => {
        await change(token, { currentPassword: factoryPassword, newPassword: "new-secret" }).expect(204);
        return "new-secret";
      },
    });
    expect(refused.status).toBe(401);
    expect(refused.headers["set-cookie"]).toBeUndefined();
    expect(await sessionTokensOf(user.id)).toEqual([token]);
    await session(token).expect(200);
    await signIn(user.username, newPassword).expect(200);
  });

  test("a sign-in that commits just before the change loses its session", async () => {
    const { user, token } = await createPlayer();
    const { signedIn, changed } = await signInHeldAfterInsert({
      user,
      startChange: () => Promise.resolve(change(token, { currentPassword: factoryPassword, newPassword: "new-secret" })),
    });
    expect([signedIn.status, changed.status]).toEqual([200, 204]);
    await session(signedIn.body.session.token as string).expect(401);
    expect(await sessionTokensOf(user.id)).toEqual([token]);
    await session(token).expect(200);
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

  test("a sign-in that verified the old password before the reset commits is refused", async () => {
    const gm = await createGm();
    const { user } = await createPlayer();
    const campaign = await createCampaign(gm.user, { members: [user] });
    const { refused, newPassword } = await signInPausedBeforeLock({
      user,
      runChange: async () => {
        const { temporaryPassword } = (await reset(gm.token, campaign.id, user.id).expect(200)).body as { temporaryPassword: string };
        return temporaryPassword;
      },
    });
    expect(refused.status).toBe(401);
    expect(refused.headers["set-cookie"]).toBeUndefined();
    expect(await sessionTokensOf(user.id)).toEqual([]);
    await signIn(user.username, newPassword).expect(200);
  });

  test("a sign-in that commits just before the reset loses its session", async () => {
    const gm = await createGm();
    const { user } = await createPlayer();
    const campaign = await createCampaign(gm.user, { members: [user] });
    const { signedIn, changed } = await signInHeldAfterInsert({
      user,
      startChange: () => Promise.resolve(reset(gm.token, campaign.id, user.id)),
    });
    expect([signedIn.status, changed.status]).toEqual([200, 200]);
    await session(signedIn.body.session.token as string).expect(401);
    expect(await sessionTokensOf(user.id)).toEqual([]);
  });
});
