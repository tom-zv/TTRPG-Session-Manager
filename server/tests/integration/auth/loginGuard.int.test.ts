import { once } from "node:events";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { RowDataPacket } from "mysql2";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { createApp } from "../../../src/app.js";
import { corePool } from "../../../src/db.js";
import { createCampaign, createGm, createInvitation, createPlayer, factoryPassword } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";
import { startSocketServer } from "../../support/socket.js";

const DAY = 86_400_000;
let agent: ReturnType<typeof createHttpAgent>;
beforeEach(() => { agent = createHttpAgent(); });

/** The test client is on loopback, so the server believes what it says about the address, as with a local proxy. */
const signIn = (username: string, password: string, address = "203.0.113.1") =>
  agent.post("/api/auth/login").set("X-Forwarded-For", address).send({ username, password });

async function sessionEnd(token: string): Promise<number> {
  const [rows] = await corePool.execute<(RowDataPacket & { expires_at: Date })[]>("SELECT expires_at FROM core.sessions WHERE token = ?", [token]);
  return rows[0]?.expires_at.getTime();
}
const setSessionEnd = (token: string, end: number) =>
  corePool.execute("UPDATE core.sessions SET expires_at = ? WHERE token = ?", [new Date(end), token]);

describe("guessing passwords", () => {
  test("nineteen slips do not matter; past twenty the right password waits too, but only at that address", async () => {
    const { user } = await createPlayer();
    for (let slip = 0; slip < 19; slip += 1) await signIn(user.username, "wrong").expect(401);
    await signIn(user.username, factoryPassword).expect(200);
    await signIn("nobody-by-this-name", "wrong").expect(401);

    const refused = await signIn(user.username, factoryPassword).expect(429);
    expect(Number(refused.headers["retry-after"])).toBeGreaterThan(14 * 60);
    expect(refused.body.message).toMatch(/15 minutes/);
    await signIn(user.username, factoryPassword, "203.0.113.2").expect(200);
  });

  test("a stranger's guesses close the account to new addresses, not to one where it is in use", async () => {
    const { user, token } = await createPlayer();
    // The session was opened elsewhere; using it is enough.
    await asToken(agent.get("/api/auth/user-session"), token).set("X-Forwarded-For", "198.51.100.7").expect(200);
    for (let round = 0; round < 10; round += 1) {
      await Promise.all(Array.from({ length: 10 }, (_, index) =>
        signIn(user.username, "wrong", `203.0.113.${round * 10 + index}`).expect(401)));
    }
    const fromNew = await signIn(user.username, factoryPassword, "192.0.2.1");
    // The database compares names without case, so another spelling is no other account.
    const respelled = await signIn(user.username.toUpperCase(), factoryPassword, "192.0.2.2");
    const fromKnown = await signIn(user.username, factoryPassword, "198.51.100.7");
    expect([fromNew.status, respelled.status, fromKnown.status]).toEqual([429, 429, 200]);
  });

  test("an address makes ten accounts, and a refused name or invitation is not one of them", async () => {
    const { user: gm } = await createGm();
    const campaign = await createCampaign(gm);
    const register = async (username: string, invitation?: string) => agent.post("/api/auth/register")
      .send({ username, password: "test-password", email: "player@example.test", invitation: invitation ?? await createInvitation(gm, campaign.id) });
    expect((await register("player-0")).status).toBe(201);
    expect((await register("player-0")).status).toBe(400);
    expect((await register("player-1", "no-such-code")).status).toBe(403);
    for (let index = 1; index < 10; index += 1) expect((await register(`player-${index}`)).status).toBe(201);
    const refused = await register("player-10");
    expect(refused.status).toBe(429);
    expect(Number(refused.headers["retry-after"])).toBeGreaterThan(0);
  });
});

describe("the address of a caller that is no local proxy", () => {
  let server: Server;
  afterEach(async () => { server.closeAllConnections(); await server[Symbol.asyncDispose](); });

  test("is its own, whatever X-Forwarded-For says", async () => {
    const app = createApp();
    server = createServer((req, res) => {
      Object.defineProperty(req.socket, "remoteAddress", { value: "203.0.113.50", configurable: true });
      app(req, res);
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/auth/login`;
    const statuses: number[] = [];
    for (let guess = 0; guess < 21; guess += 1) {
      const answer = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Forwarded-For": `198.51.100.${guess}` },
        body: JSON.stringify({ username: "nobody", password: "wrong" }),
      });
      await answer.arrayBuffer();
      statuses.push(answer.status);
    }
    expect(statuses).toEqual([...Array<number>(20).fill(401), 429]);
  });
});

describe("how long a session lasts", () => {
  test("a GM's ends after 30 days, a player's effectively never", async () => {
    const [gm, player] = [await createGm(), await createPlayer()];
    expect(Math.abs(await sessionEnd(gm.token) - Date.now() - 30 * DAY)).toBeLessThan(60_000);
    expect(await sessionEnd(player.token)).toBeGreaterThan(Date.now() + 9 * 365 * DAY);
  });

  test("use renews a GM's session once a day and cuts one that still has years", async () => {
    const { token } = await createGm();
    const use = () => asToken(agent.get("/api/auth/user-session"), token).expect(200);
    const halfADayOld = Math.floor(Date.now() / 1000) * 1000 + 29.5 * DAY;
    await setSessionEnd(token, halfADayOld);
    await use();
    expect(await sessionEnd(token)).toBe(halfADayOld);

    for (const end of [Date.now() + 5 * DAY, Date.now() + 9 * 365 * DAY]) {
      await setSessionEnd(token, end);
      const { body } = await use();
      expect(Math.abs(await sessionEnd(token) - Date.now() - 30 * DAY)).toBeLessThan(60_000);
      expect(Math.abs(Date.parse(body.session.expiresAt) - Date.now() - 30 * DAY)).toBeLessThan(60_000);
    }
  });

  test("an ended GM session is refused by HTTP, to every request of a page at once, and by the socket", async () => {
    const { token } = await createGm();
    const server = await startSocketServer();
    await setSessionEnd(token, Date.now() - 5_000);
    await expect(server.connect("/encounter", token)).rejects.toThrow(/invalid token/);

    const again = await createGm();
    await setSessionEnd(again.token, Date.now() - 5_000);
    const answers = await Promise.all(Array.from({ length: 6 }, () => asToken(agent.get("/api/users"), again.token)));
    expect(answers.map(answer => answer.status)).toEqual(Array(6).fill(401));
  });
});
