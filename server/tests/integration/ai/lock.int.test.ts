import type { RowDataPacket } from "mysql2";
import { beforeEach, describe, expect, test } from "vitest";
import type { AiDevicesDTO, AiLockDTO } from "shared/DTO/ai/types.js";
import { corePool } from "src/db.js";
import { createAiGm } from "../../support/aiLock.js";
import { createGm, createPlayer, factoryPassword } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";

const MINUTE = 60_000;
let agent: ReturnType<typeof createHttpAgent>;
beforeEach(() => { agent = createHttpAgent(); });

type Headers = Record<string, string>;
const onThisPc: Headers = { Origin: "http://localhost:5173" };
const serve: Headers = {
  Origin: "https://pc.tail1.ts.net", "X-Forwarded-Host": "pc.tail1.ts.net", "X-Forwarded-For": "100.64.0.9", "X-Forwarded-Proto": "https", "Tailscale-User-Login": "gm@example.test",
};

/** One browser signed in as one account. It keeps its device cookie by hand, so two can share an account. */
function browser(token: string, cookie = "") {
  const call = (method: "get" | "post" | "delete" | "patch", path: string, headers: Headers = onThisPc) => {
    const request = asToken(agent[method](path), token).set(headers);
    // The shared agent has already added the cookies of every browser here.
    request.cookies = "";
    return request.set("Cookie", cookie);
  };
  return {
    call,
    get cookie() { return cookie; },
    lock: async (headers?: Headers) => (await call("get", "/api/ai/lock", headers).expect(200)).body as AiLockDTO,
    devices: async () => ((await call("get", "/api/ai/devices").expect(200)).body as AiDevicesDTO).devices,
    async unlock(password: string, code?: string, headers?: Headers) {
      const answer = await call("post", "/api/ai/unlock", headers).send({ password, code });
      const set = (answer.headers["set-cookie"] as unknown as string[] | undefined)?.[0];
      if (set) cookie = set.split(";")[0];
      return answer;
    },
  };
}

async function anotherSession(username: string): Promise<string> {
  const { body } = await agent.post("/api/auth/login").send({ username, password: factoryPassword }).expect(200);
  return body.session.token as string;
}

/** Lets the one-use rule be tested where it matters and not stand in the way elsewhere. */
const forgetUsedCode = () => corePool.execute("UPDATE core.ai_locks SET last_code_step = 0");
/** Moves a stored time, instead of waiting. */
const setTime = (sql: string, time: number) => corePool.execute(sql, [new Date(time)]);

describe("who reaches the AI", () => {
  test("a player gets the plain 403 on every route and neither has nor sets the switch", async () => {
    const player = await createPlayer();
    await corePool.execute("UPDATE core.users SET preferences = ? WHERE id = ?", [JSON.stringify({ ai: { enabled: true } }), player.user.id]);
    const { call } = browser(player.token);
    const answers = [
      await call("get", "/api/ai/lock"), await call("post", "/api/ai/unlock").send({ password: "x", code: "123456" }),
      await call("post", "/api/ai/lock"), await call("get", "/api/ai/devices"), await call("delete", "/api/ai/devices/1"),
      await call("get", "/api/ai/anything"),
    ];
    for (const { status, body } of answers) expect([status, body]).toEqual([403, { message: "Only GMs can do this" }]);
    await call("get", "/api/users/me/preferences").expect(200, { preferences: {} });
    await call("patch", "/api/users/me/preferences").send({ ai: { enabled: true } }).expect(403);
  });

  test("a GM is told what is missing, step by step, and nothing opens before the last", async () => {
    const { token } = await createGm();
    const mine = browser(token);
    const devices = async () => {
      const { status, body } = await mine.call("get", "/api/ai/devices");
      return [status, body.details?.aiStep];
    };
    expect([(await mine.lock()).step, await devices()]).toEqual(["off", [403, "off"]]);
    await mine.call("patch", "/api/users/me/preferences").send({ ai: { enabled: true } }).expect(200, { preferences: { ai: { enabled: true } } });
    expect([(await mine.lock()).step, await devices()]).toEqual(["notSetUp", [403, "notSetUp"]]);
    const refused = await mine.unlock("any-password-at-all", "123456");
    expect([refused.status, refused.body.details]).toEqual([403, { aiStep: "notSetUp" }]);

    const ready = await createAiGm();
    const { status, body } = await browser(ready.token).call("get", "/api/ai/devices");
    expect([status, body.details]).toEqual([403, { aiStep: "locked" }]);
    await agent.get("/api/ai/lock").expect(401);
  });
});

describe("the way in", () => {
  const funnel: Headers = { ...serve, "Tailscale-Funnel-Request": "?1" };
  const nameless: Headers = { Origin: "https://pc.tail1.ts.net", "X-Forwarded-For": "203.0.113.5" };

  test("Funnel, an unnamed proxy and the network address are refused before the lock is looked at", async () => {
    const gm = await createAiGm();
    const mine = browser(gm.token);
    for (const headers of [funnel, nameless, { Origin: "http://192.168.1.5:5173" }]) {
      const refused = await mine.unlock(gm.password, gm.code(), headers);
      expect([refused.status, refused.body]).toEqual(
        [403, { message: "AI works only on this PC or through Tailscale", details: { aiStep: "elsewhere" } }]);
      expect((await mine.lock(headers)).step).toBe("elsewhere");
    }
    // Not even counted: a stranger on Funnel cannot close the lock.
    expect((await mine.unlock(gm.password, gm.code(), serve)).body.step).toBeNull();
  });

  test("an unlocked session is refused once it comes through Funnel, and still open on this PC", async () => {
    const gm = await createAiGm();
    const mine = browser(gm.token);
    await mine.unlock(gm.password, gm.code());
    const answers = [
      await mine.call("get", "/api/ai/devices"), await mine.call("get", "/api/ai/devices", serve), await mine.call("get", "/api/ai/devices", funnel),
    ];
    expect(answers.map(answer => answer.status)).toEqual([200, 200, 403]);
  });
});

describe("unlocking", () => {
  test("a new browser needs a code and is then known: later the password is enough, there only", async () => {
    const gm = await createAiGm();
    const mine = browser(gm.token);
    const withoutCode = await mine.unlock(gm.password);
    expect([withoutCode.status, (await mine.lock()).knownDevice]).toEqual([400, false]);

    const opened = await mine.unlock(gm.password, gm.code());
    expect(opened.body).toMatchObject({ step: null, knownDevice: true });
    expect(Date.parse(opened.body.unlockedUntil) - Date.now()).toBeGreaterThan(11.9 * 60 * MINUTE);
    expect(opened.headers["set-cookie"][0]).toMatch(/HttpOnly; SameSite=Strict$/);
    expect(await mine.lock()).toEqual(opened.body);

    const locked = await mine.call("post", "/api/ai/lock").expect(200);
    expect(locked.body).toMatchObject({ step: "locked", knownDevice: true });
    expect((await mine.unlock(gm.password)).body.step).toBeNull();

    // The same account elsewhere, and a session token copied without the cookie.
    const elsewhere = browser(await anotherSession(gm.user.username));
    expect((await elsewhere.unlock(gm.password)).status).toBe(400);
    expect((await browser(gm.token).lock()).step).toBe("locked");
  });

  test("over HTTPS the browser is told to keep the cookie to HTTPS", async () => {
    const gm = await createAiGm();
    const opened = await browser(gm.token).unlock(gm.password, gm.code(), serve);
    expect(opened.headers["set-cookie"][0]).toMatch(/; Secure/);
  });

  test("a code works once, also for two browsers at the same moment, and says no more than a wrong password", async () => {
    const gm = await createAiGm();
    const code = gm.code();
    const browsers = await Promise.all([1, 2].map(async () => browser(await anotherSession(gm.user.username))));
    const answers = await Promise.all(browsers.map(one => one.unlock(gm.password, code)));
    expect(answers.map(answer => answer.status).sort()).toEqual([200, 400]);

    await forgetUsedCode();
    const wrongPassword = await browser(gm.token).unlock("not-the-password", gm.code());
    const used = answers.find(answer => answer.status === 400);
    expect(wrongPassword.body).toEqual(used?.body);
  });

  test("the cookie of another GM, of a removed device and of one no longer trusted all count as a new browser", async () => {
    const [gm, other] = [await createAiGm(), await createAiGm()];
    const theirs = browser(other.token);
    await theirs.unlock(other.password, other.code());
    const secret = theirs.cookie.split("=")[1];
    const stolen = browser(gm.token, `ttrpg-ai-device-${gm.user.id}=${secret}`);
    expect((await stolen.lock()).knownDevice).toBe(false);
    expect((await stolen.unlock(gm.password)).status).toBe(400);

    const mine = browser(gm.token);
    await mine.unlock(gm.password, gm.code());
    const [device] = await mine.devices();
    expect(device).toMatchObject({ current: true });
    // Another GM's device cannot be removed.
    await theirs.call("delete", `/api/ai/devices/${device.id}`).expect(404);
    await mine.call("delete", `/api/ai/devices/${device.id}`).expect(204);
    expect(await mine.lock()).toMatchObject({ step: "locked", knownDevice: false });

    await forgetUsedCode();
    await mine.unlock(gm.password, gm.code());
    await setTime("UPDATE core.ai_devices SET trusted_until = ?", Date.now() - MINUTE);
    expect(await mine.lock()).toMatchObject({ step: "locked", knownDevice: false });
    expect((await mine.unlock(gm.password)).status).toBe(400);
  });
});

describe("guessing", () => {
  test("of twenty guesses at once five are looked at, and a restart changes nothing about the wait", async () => {
    const gm = await createAiGm();
    const stranger = browser(gm.token);
    const answers = await Promise.all(Array.from({ length: 20 }, () => stranger.unlock("wrong-password", "000000")));
    expect(answers.filter(answer => answer.status === 400)).toHaveLength(5);
    const refused = answers.filter(answer => answer.status === 429);
    expect(refused).toHaveLength(15);
    expect(Number(refused[0].headers["retry-after"])).toBeGreaterThan(14 * 60);

    agent = createHttpAgent();
    expect((await stranger.unlock(gm.password, gm.code())).status).toBe(429);
    const { closedUntil } = await stranger.lock();
    expect(Date.parse(closedUntil!)).toBeGreaterThan(Date.now() + 14 * MINUTE);
  });

  test("a stranger who closed the lock for new browsers does not close it for a known one, nor the other way round", async () => {
    const gm = await createAiGm();
    const mine = browser(gm.token);
    await mine.unlock(gm.password, gm.code());
    await mine.call("post", "/api/ai/lock").expect(200);
    const stranger = browser(await anotherSession(gm.user.username));
    for (let guess = 0; guess < 5; guess += 1) await stranger.unlock("wrong-password", "000000");

    expect([(await stranger.unlock(gm.password, gm.code())).status, (await mine.unlock(gm.password)).status]).toEqual([429, 200]);

    await corePool.execute("UPDATE core.ai_locks SET failed_tries = 0, closed_until = NULL");
    await forgetUsedCode();
    for (let guess = 0; guess < 5; guess += 1) await mine.unlock("wrong-password");
    expect([(await mine.unlock(gm.password)).status, (await stranger.unlock(gm.password, gm.code())).status]).toEqual([429, 200]);
  });

  test("each five wrong tries double the wait, up to a day, and a right one starts over", async () => {
    const gm = await createAiGm();
    const mine = browser(gm.token);
    const closedFor = async () => Math.round((Date.parse((await mine.lock()).closedUntil!) - Date.now()) / MINUTE);
    const waits: number[] = [];
    for (const before of [4, 9, 14, 39, 4_999]) {
      await corePool.execute("UPDATE core.ai_locks SET failed_tries = ?, closed_until = NULL", [before]);
      await mine.unlock("wrong-password", "000000");
      waits.push(await closedFor());
    }
    expect(waits).toEqual([15, 30, 60, 1440, 1440]);
    // The wait is over.
    await setTime("UPDATE core.ai_locks SET closed_until = ?", Date.now() - 5_000);
    expect((await mine.unlock(gm.password, gm.code())).status).toBe(200);
    const [rows] = await corePool.execute<RowDataPacket[]>("SELECT failed_tries FROM core.ai_locks");
    expect(rows).toEqual([{ failed_tries: 0 }]);
  });
});

describe("the end of an unlock", () => {
  const unlocked = async () => {
    const gm = await createAiGm();
    const mine = browser(gm.token);
    expect((await mine.unlock(gm.password, gm.code())).body.step).toBeNull();
    return { gm, mine };
  };

  test("after twelve hours", async () => {
    const { mine } = await unlocked();
    await setTime("UPDATE core.ai_unlocks SET unlocked_until = ?", Date.now() - 5_000);
    expect(await mine.lock()).toMatchObject({ step: "locked", knownDevice: true, unlockedUntil: null });
  });

  test("with the switch, which asks for the password again when it is back on", async () => {
    const { gm, mine } = await unlocked();
    const set = (enabled: boolean) => mine.call("patch", "/api/users/me/preferences").send({ ai: { enabled } }).expect(200);
    await set(false);
    expect((await mine.lock()).step).toBe("off");
    const refused = await mine.unlock(gm.password);
    expect(refused.body.details).toEqual({ aiStep: "off" });
    await set(true);
    expect(await mine.lock()).toMatchObject({ step: "locked", knownDevice: true });
  });

  test("with a password change, for the session that stays signed in too", async () => {
    const { mine } = await unlocked();
    await mine.call("patch", "/api/users/me/preferences").send({ feedback: { sound: true } }).expect(200);
    expect((await mine.lock()).step).toBeNull();
    await asToken(agent.put("/api/auth/password"), (await sessionToken())).send({ currentPassword: factoryPassword, newPassword: "another-sign-in" }).expect(204);
    expect((await mine.lock()).step).toBe("locked");
  });

  test("with the lock itself: without its row, as after db:reset, AI is shut and never open", async () => {
    const { gm, mine } = await unlocked();
    await corePool.execute("DELETE FROM core.ai_locks");
    expect((await mine.lock()).step).toBe("notSetUp");
    expect((await mine.unlock(gm.password, gm.code())).status).toBe(403);
    await mine.call("get", "/api/ai/devices").expect(403);
  });

  async function sessionToken(): Promise<string> {
    const [rows] = await corePool.execute<(RowDataPacket & { session_token: string })[]>("SELECT session_token FROM core.ai_unlocks");
    return rows[0].session_token;
  }
});
