import type { Socket } from "socket.io-client";
import { io } from "socket.io-client";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { AiLockDTO } from "shared/DTO/ai/types.js";
import { AiSocketEvents, type AiLockReadAck } from "shared/sockets/ai/types.js";
import { corePool } from "src/db.js";
import { getSocketIO } from "src/socket/index.js";
import { createAiGm } from "../../support/aiLock.js";
import { createGm, createPlayer, factoryPassword } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";
import { emitWithAck, startSocketServer, waitForEvent } from "../../support/socket.js";

let agent: ReturnType<typeof createHttpAgent>;
let url: string;
const open = new Set<Socket>();
beforeEach(async () => {
  agent = createHttpAgent();
  ({ url } = await startSocketServer());
  // Stands for what later features add behind the door.
  getSocketIO().of("/ai").on("connection", socket => {
    socket.on("test:act", (ack: (answer: unknown) => void) => { ack({ success: true }); });
  });
});
afterEach(() => { for (const socket of open) socket.disconnect(); open.clear(); });

async function connect(token: string, headers: Record<string, string> = {}): Promise<Socket> {
  const socket = io(`${url}/ai`, { auth: { token }, extraHeaders: headers, autoConnect: false, forceNew: true, reconnection: false });
  open.add(socket);
  const connected = waitForEvent(socket, "connect");
  socket.connect();
  await connected;
  return socket;
}
const act = (socket: Socket) => socket.timeout(3000).emitWithAck("test:act") as Promise<unknown>;
const readLock = async (socket: Socket) => await emitWithAck(socket, AiSocketEvents.READ_LOCK, {}) as AiLockReadAck;

async function unlockedGm() {
  const gm = await createAiGm();
  const opened = await asToken(agent.post("/api/ai/unlock"), gm.token).set("Origin", "http://localhost:5173")
    .send({ password: gm.password, code: gm.code() }).expect(200);
  const cookie = opened.headers["set-cookie"][0].split(";")[0];
  return { ...gm, cookie, socket: await connect(gm.token, { Cookie: cookie }) };
}

test("a player, a GM with the switch off and a GM on a forbidden way in cannot connect", async () => {
  const [player, off, gm] = [await createPlayer(), await createGm(), await createAiGm()];
  await expect(connect(player.token)).rejects.toThrow(/GM only/);
  await expect(connect(off.token)).rejects.toThrow(/switched off/);
  const elsewhere = /only on this PC or through Tailscale/;
  const login = { "X-Forwarded-For": "100.64.0.9", "Tailscale-User-Login": "gm@example.test" };
  await expect(connect(gm.token, { ...login, "Tailscale-Funnel-Request": "?1" })).rejects.toThrow(elsewhere);
  await expect(connect(gm.token, { "X-Forwarded-For": "203.0.113.5" })).rejects.toThrow(elsewhere);
  await expect(connect(gm.token, { Origin: "http://192.168.1.5:5173" })).rejects.toThrow(elsewhere);
  expect((await connect(gm.token, login)).connected).toBe(true);
});

test("a locked GM hears of the lock and gets nothing else; the unlocked browser gets through", async () => {
  const gm = await unlockedGm();
  expect(await readLock(gm.socket)).toMatchObject({ success: true, lock: { step: null, knownDevice: true } });
  expect(await act(gm.socket)).toEqual({ success: true });

  const withoutCookie = await connect(gm.token);
  expect(await readLock(withoutCookie)).toMatchObject({ success: true, lock: { step: "locked", knownDevice: false } });
  expect(await act(withoutCookie)).toEqual({ success: false, error: "AI is locked", aiStep: "locked" });
});

test("locking tells the open socket, and its next action is refused", async () => {
  const { socket, token, cookie } = await unlockedGm();
  await readLock(socket);
  const told = waitForEvent(socket, AiSocketEvents.LOCK);
  await asToken(agent.post("/api/ai/lock"), token).set({ Cookie: cookie, Origin: "http://localhost:5173" }).expect(200);
  expect((await told)[0] as AiLockDTO).toMatchObject({ step: "locked", knownDevice: true });
  expect(await act(socket)).toMatchObject({ success: false, aiStep: "locked" });
});

test("a password change locks the socket of the session that stays signed in", async () => {
  const { socket, token } = await unlockedGm();
  await asToken(agent.put("/api/auth/password"), token).send({ currentPassword: factoryPassword, newPassword: "another-sign-in" }).expect(204);
  expect(await act(socket)).toMatchObject({ success: false, aiStep: "locked" });
});

test("a logout and the switch close the socket", async () => {
  const first = await unlockedGm();
  const loggedOut = waitForEvent(first.socket, "disconnect");
  await asToken(agent.post("/api/auth/logout"), first.token).expect(205);
  expect(await loggedOut).toContain("io server disconnect");

  const second = await unlockedGm();
  const switchedOff = waitForEvent(second.socket, "disconnect");
  await asToken(agent.patch("/api/users/me/preferences"), second.token).send({ ai: { enabled: false } }).expect(200);
  expect(await switchedOff).toContain("io server disconnect");
});

test("a session that ended, or a user who is no GM any more, without the socket being told: the next action is refused", async () => {
  for (const change of ["DELETE FROM core.sessions WHERE user_id = ?", "UPDATE core.users SET is_gm = 0 WHERE id = ?"]) {
    const gm = await unlockedGm();
    expect(await act(gm.socket)).toEqual({ success: true });
    await corePool.execute(change, [gm.user.id]);
    expect(await act(gm.socket)).toEqual({ success: false, error: "Your session has ended" });
  }
});
