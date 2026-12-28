import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import sharp from "sharp";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { importCover } from "../../../src/api/gallery/imageStore.js";
import { corePool } from "../../../src/db.js";
import { useTempLibrary, wav, writeAudio } from "../../support/audioLibrary.js";
import { createGm, createPlayer, factoryPassword } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";

const DAY = 86_400_000;
const SOUND = "/audio/music/Theme.wav";
let cover: string;
let media: string;
const PLAIN = "ttrpg-media";
const OVER_HTTPS = "__Secure-ttrpg-media";

// Restores the real library's paths afterwards. Like a browser, the agent keeps cookies and sends them by path.
useTempLibrary();
let agent: ReturnType<typeof createHttpAgent>;
beforeEach(async () => {
  await writeAudio("music/Theme.wav", wav(2));
  media = await mkdtemp(path.join(tmpdir(), "audio-covers-"));
  vi.stubEnv("TTRPG_GALLERY_DIR", media);
  const data = await sharp({ create: { width: 8, height: 8, channels: 3, background: "#ff00aa" } }).png().toBuffer();
  cover = await importCover(data);
  agent = createHttpAgent();
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(media, { recursive: true, force: true });
});

const withCookie = (url: string, token: string, name = PLAIN) => agent.get(url).set("Cookie", `${name}=${token}`);
const statuses = async (token: string) => [(await withCookie(SOUND, token)).status, (await withCookie(cover, token)).status];
/** What the agent's own cookies open. */
const opens = async () => [(await agent.get(SOUND)).status, (await agent.get(cover)).status];
const signIn = (username: string) => agent.post("/api/auth/login").send({ username, password: factoryPassword }).expect(200);
const loadPage = (token: string) => asToken(agent.get("/api/auth/user-session"), token).expect(200);
const setSessionEnd = (token: string, end: number) =>
  corePool.execute("UPDATE core.sessions SET expires_at = ? WHERE token = ?", [new Date(end), token]);
const setCookies = (headers: Record<string, unknown>) => (headers["set-cookie"] ?? []) as string[];

describe("who gets a file", () => {
  test("only a GM gets sounds and private covers", async () => {
    const [gm, player] = [await createGm(), await createPlayer()];
    expect(await statuses(gm.token)).toEqual([200, 200]);
    expect(await statuses(player.token)).toEqual([403, 403]);
    expect(await statuses("made-up")).toEqual([401, 401]);
    expect(await opens()).toEqual([401, 401]);
  });

  test("a refusal is the same for a file that exists and one that does not", async () => {
    const player = await createPlayer();
    const answer = async (url: string, token?: string) => {
      const { status, body, headers } = await (token ? withCookie(url, token) : agent.get(url));
      return { status, body, headers: { ...headers, date: undefined } };
    };
    expect(await answer("/audio/music/Missing.wav")).toEqual(await answer(SOUND));
    expect(await answer("/audio/covers/missing.webp")).toEqual(await answer(cover));
    expect(await answer("/audio/music")).toEqual(await answer(SOUND));
    expect(await answer("/audio/music/Missing.wav", player.token)).toEqual(await answer(SOUND, player.token));
    expect((await answer("/audio/covers/missing.webp", player.token)).status).toBe(403);
  });

  test("an ended session and a GM who is none any more are refused at the next request", async () => {
    const [ended, demoted] = [await createGm(), await createGm()];
    expect([await statuses(ended.token), await statuses(demoted.token)]).toEqual([[200, 200], [200, 200]]);
    await setSessionEnd(ended.token, Date.now() - 5_000);
    await corePool.execute("UPDATE core.users SET is_gm = 0 WHERE id = ?", [demoted.user.id]);
    expect([await statuses(ended.token), await statuses(demoted.token)]).toEqual([[401, 401], [403, 403]]);
  });

  test("the cookie alone does not open the API", async () => {
    const { token } = await createGm();
    for (const name of [PLAIN, OVER_HTTPS, "sessionToken"]) {
      const answers = [await withCookie("/api/auth/user-session", token, name), await withCookie("/api/audio/files", token, name)];
      expect(answers.map(answer => answer.status)).toEqual([401, 401]);
    }
  });
});

describe("how a file is sent", () => {
  test("a part of a sound, its headers alone and an unchanged file answer as before, for this browser only", async () => {
    const { token } = await createGm();
    const whole = await withCookie(SOUND, token).expect(200);
    expect(whole.headers).toMatchObject({ "content-type": "audio/wav", "accept-ranges": "bytes", "cache-control": "private, max-age=0" });
    expect(whole.headers.etag && whole.headers["last-modified"]).toBeTruthy();

    const part = await withCookie(SOUND, token).set("Range", "bytes=1000-1099").expect(206);
    expect(part.headers).toMatchObject({ "content-range": `bytes 1000-1099/${wav(2).length}`, "content-length": "100" });
    const head = await agent.head(SOUND).set("Cookie", `${PLAIN}=${token}`).expect(200);
    expect(head.headers["content-length"]).toBe(String(wav(2).length));
    const unchanged = await withCookie(SOUND, token).set("If-None-Match", whole.headers.etag).expect(304);
    expect(unchanged.headers["cache-control"]).toBe("private, max-age=0");
    // A copy the browser kept is no way around the check.
    await agent.get(SOUND).set("If-None-Match", whole.headers.etag).expect(401);
  });

  test("loading files does not renew the session", async () => {
    const { token } = await createGm();
    const end = Math.floor(Date.now() / 1000) * 1000 + 5 * DAY;
    await setSessionEnd(token, end);
    expect(await statuses(token)).toEqual([200, 200]);
    const [rows] = await corePool.query("SELECT expires_at FROM core.sessions WHERE token = ?", [token]);
    expect(rows).toEqual([{ expires_at: new Date(end) }]);
  });
});

describe("how a browser gets and loses the cookies", () => {
  test("signing in opens the files, and another account in the same browser takes them over", async () => {
    const [gm, player] = [await createGm(), await createPlayer()];
    await signIn(gm.user.username);
    expect(await opens()).toEqual([200, 200]);
    await signIn(player.user.username);
    // The GM's cookie for sounds is gone, so the server sees a stranger there.
    expect(await opens()).toEqual([401, 401]);
    await signIn(gm.user.username);
    expect(await opens()).toEqual([200, 200]);
  });

  test("a page loaded with a session from before the cookies opens the files", async () => {
    const gm = await createGm();
    expect(await opens()).toEqual([401, 401]);
    await loadPage(gm.token);
    expect(await opens()).toEqual([200, 200]);
  });

  test("logging out closes them, for a copy of the cookie too and when the session has ended already", async () => {
    const gm = await createGm();
    await loadPage(gm.token);
    const logout = () => asToken(agent.post("/api/auth/logout"), gm.token);
    const left = await logout().expect(205);
    expect(setCookies(left.headers).map(cookie => cookie.split(";")[0])).toEqual([`${PLAIN}=`]);
    expect(await opens()).toEqual([401, 401]);
    expect(await statuses(gm.token)).toEqual([401, 401]);
    expect(setCookies((await logout().expect(404)).headers)).toHaveLength(1);
  });

  test("scripts cannot read them, other sites cannot use them, and they end with the session", async () => {
    const gm = await createGm();
    const { headers, body } = await loadPage(gm.token);
    const expires = new Date(body.session.expiresAt).toUTCString();
    expect(setCookies(headers)).toEqual([
      `${PLAIN}=${gm.token}; Path=/audio; Expires=${expires}; HttpOnly; SameSite=Strict`]);
  });

  test("over HTTPS behind a proxy they are Secure and separate from those of a plain address", async () => {
    const gm = await createGm();
    const { headers } = await loadPage(gm.token).set("X-Forwarded-Proto", "https");
    expect(setCookies(headers)).toHaveLength(1);
    for (const cookie of setCookies(headers)) expect(cookie).toMatch(/^__Secure-ttrpg-media=.*; HttpOnly; Secure; SameSite=Strict$/);

    await withCookie(SOUND, gm.token, OVER_HTTPS).set("X-Forwarded-Proto", "https").expect(200);
    await withCookie(SOUND, gm.token, PLAIN).set("X-Forwarded-Proto", "https").expect(401);
    const left = await asToken(agent.post("/api/auth/logout"), gm.token).set("X-Forwarded-Proto", "https").expect(205);
    // A browser ignores a removal of a __Secure- cookie that is not Secure itself.
    for (const cookie of setCookies(left.headers)) expect(cookie).toMatch(/^__Secure-ttrpg-media=;.*Expires=Thu, 01 Jan 1970.*; Secure/);
  });

  test("a page that stays open gets them again when its use renews the session, and not otherwise", async () => {
    const gm = await createGm();
    const use = () => asToken(agent.get("/api/users"), gm.token).expect(200);
    expect(setCookies((await use()).headers)).toEqual([]);
    await setSessionEnd(gm.token, Date.now() + 5 * DAY);
    const cookies = setCookies((await use()).headers);
    expect(cookies).toHaveLength(1);
    for (const cookie of cookies) {
      const end = Date.parse(/Expires=([^;]+)/.exec(cookie)![1]);
      expect(Math.abs(end - Date.now() - 30 * DAY)).toBeLessThan(60_000);
    }
  });
});
