import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { brotliCompressSync, gzipSync } from "node:zlib";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { serverConfig } from "../../../src/config/server-config.js";
import { createAiGm } from "../../support/aiLock.js";
import { useTempLibrary, wav, writeAudio } from "../../support/audioLibrary.js";
import { createGm, createPlayer } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";

const SOUND = "/audio/music/Theme.wav";
const PICTURE = "/images/goblin.png";
const SCRIPT = "/assets/Notes-AB_12-xz.js";
const MEDIA_COOKIE = "ttrpg-media";
const ON_THIS_PC = { Origin: "http://localhost:5173" };

const realRootDir = serverConfig.rootDir;
const realNodeEnv = process.env.NODE_ENV;
let workspaceRoot: string;

beforeAll(async () => {
  workspaceRoot = await fs.mkdtemp(path.join(tmpdir(), "ttrpg-prod-client-"));
  const clientDist = path.join(workspaceRoot, "client", "dist");
  await fs.mkdir(path.join(workspaceRoot, "server"), { recursive: true });
  await fs.mkdir(path.join(clientDist, "assets"), { recursive: true });
  for (const [file, body] of [["index.html", "<html>app</html>"], [SCRIPT.slice(1), "start()"]]) {
    const fullPath = path.join(clientDist, file);
    await fs.writeFile(fullPath, body);
    await fs.writeFile(`${fullPath}.gz`, gzipSync(body));
    await fs.writeFile(`${fullPath}.br`, brotliCompressSync(body));
  }
  await fs.writeFile(path.join(clientDist, "manifest.webmanifest"), JSON.stringify({ name: "TTRPG Session Manager" }));
  await fs.writeFile(path.join(clientDist, "favicon.ico"), Buffer.from([0, 0, 1, 0]));
});

afterAll(async () => {
  await fs.rm(workspaceRoot, { recursive: true, force: true });
});

useTempLibrary();

let agent: ReturnType<typeof createHttpAgent>;
beforeEach(async () => {
  serverConfig.rootDir = path.join(workspaceRoot, "server");
  process.env.NODE_ENV = "production";
  await writeAudio("music/Theme.wav", wav(2));
  await fs.mkdir(path.join(serverConfig.publicDir, "images"), { recursive: true });
  await fs.writeFile(path.join(serverConfig.publicDir, "images/goblin.png"), "picture");
  agent = createHttpAgent();
});

afterEach(() => {
  serverConfig.rootDir = realRootDir;
  if (realNodeEnv === undefined) {
    delete process.env.NODE_ENV;
  } else {
    process.env.NODE_ENV = realNodeEnv;
  }
});

const withMediaCookie = (method: "get" | "head", url: string, token: string) =>
  agent[method](url).set("Cookie", `${MEDIA_COOKIE}=${token}`);

describe("production missing API and media paths", () => {
  test("unknown API paths answer 404 JSON for GET and 404 non-HTML for HEAD, never the app document", async () => {
    const gm = await createGm();
    const cases: Array<{ path: string; token?: string }> = [
      { path: "/api/nope" },
      { path: "/api/audio/nope", token: gm.token },
      { path: "/api" },
    ];

    for (const { path: url, token } of cases) {
      const getReq = token ? asToken(agent.get(url), token) : agent.get(url);
      const getRes = await getReq.expect(404).expect("Content-Type", /application\/json/);
      expect(getRes.body).toEqual({ message: expect.any(String) });
      expect(getRes.text).not.toContain("<html");

      const headReq = token ? asToken(agent.head(url), token) : agent.head(url);
      const headRes = await headReq.expect(404);
      expect(headRes.headers["content-type"]).toMatch(/application\/json/);
      expect(headRes.headers["content-type"]).not.toMatch(/html/);
    }
  });

  test("absent GM sounds, absent signed-in pictures and media directories answer 404 instead of the app document", async () => {
    const [gm, player] = [await createGm(), await createPlayer()];
    const cases: Array<{ url: string; token: string }> = [
      { url: "/audio/music/Missing.wav", token: gm.token },
      { url: "/images/missing.png", token: player.token },
      { url: "/images/", token: player.token },
    ];

    for (const { url, token } of cases) {
      const getRes = await withMediaCookie("get", url, token).expect(404);
      expect(getRes.headers["content-type"]).not.toMatch(/html/);
      expect(getRes.text).not.toContain("<html");

      const headRes = await withMediaCookie("head", url, token).expect(404);
      expect(headRes.headers["content-type"]).not.toMatch(/html/);
    }
  });

  test("authentication, role and AI lock checks still run before missing-path 404s", async () => {
    const [gm, player, aiGm] = [await createGm(), await createPlayer(), await createAiGm()];

    // Anonymous gets 401 for present and absent media alike.
    for (const url of [SOUND, "/audio/music/Missing.wav", PICTURE, "/images/missing.png"]) {
      await agent.get(url).expect(401);
    }

    // A player gets 403 for absent audio.
    await withMediaCookie("get", "/audio/music/Missing.wav", player.token).expect(403);

    // Anonymous gets 401 and a player gets 403 under /api/ai/nope and /api/audio/nope.
    for (const url of ["/api/ai/nope", "/api/audio/nope"]) {
      await agent.get(url).expect(401);
      await asToken(agent.get(url), player.token).expect(403);
    }

    // A GM with the AI lock closed gets the same refusal for /api/ai/nope as for /api/ai/chats.
    const realAi = await asToken(agent.get("/api/ai/chats"), aiGm.token).set(ON_THIS_PC).expect(403);
    const missingAi = await asToken(agent.get("/api/ai/nope"), aiGm.token).set(ON_THIS_PC).expect(403);
    expect(missingAi.body).toEqual(realAi.body);

    // A media cookie alone does not open the API.
    await withMediaCookie("get", "/api/auth/user-session", gm.token).expect(401);
    await withMediaCookie("get", "/api/audio/files", gm.token).expect(401);
  });

  test("present media and existing API endpoints keep their responses", async () => {
    const [gm, player] = [await createGm(), await createPlayer()];

    const sound = await withMediaCookie("get", SOUND, gm.token).expect(200);
    expect(sound.headers).toMatchObject({
      "content-type": "audio/wav",
      "cache-control": "private, max-age=0",
    });

    const partial = await withMediaCookie("get", SOUND, gm.token)
      .set("Range", "bytes=0-99")
      .expect(206);
    expect(partial.headers).toMatchObject({
      "content-range": `bytes 0-99/${wav(2).length}`,
      "content-length": "100",
    });

    const picture = await withMediaCookie("get", PICTURE, player.token).expect(200);
    expect(picture.headers["cache-control"]).toBe("private, max-age=0");

    const session = await asToken(agent.get("/api/auth/user-session"), gm.token)
      .expect(200)
      .expect("Content-Type", /application\/json/);
    expect(session.body.user).toMatchObject({ id: gm.user.id, username: gm.user.username });
  });

  test("client entry, deep links, static assets, hashed chunks and obsolete chunks keep their behaviour", async () => {
    let entryEtag: string | undefined;
    for (const route of ["/", "/encounter-manager/1/2", "/sound-manager"]) {
      const res = await agent.get(route)
        .set("Accept-Encoding", "br")
        .expect(200, "<html>app</html>")
        .expect("Content-Type", /html/)
        .expect("Cache-Control", "no-cache")
        .expect("Content-Encoding", "br");
      expect(res.headers.etag).toBeTruthy();
      entryEtag ??= res.headers.etag;

      await agent.get(route)
        .set("Accept-Encoding", "br")
        .set("If-None-Match", res.headers.etag)
        .expect(304)
        .expect("Cache-Control", "no-cache");
    }
    expect(entryEtag).toBeTruthy();

    const manifest = await agent.get("/manifest.webmanifest").expect(200);
    expect(manifest.headers["content-type"]).toMatch(/manifest\+json|json/);

    const favicon = await agent.get("/favicon.ico").expect(200);
    expect(favicon.headers["content-type"]).toMatch(/icon/);

    await agent.get(SCRIPT)
      .set("Accept-Encoding", "gzip, deflate, br")
      .expect(200, "start()")
      .expect("Content-Encoding", "br")
      .expect("Content-Type", /javascript/)
      .expect("Cache-Control", /max-age=31536000, immutable/)
      .expect("Vary", /Accept-Encoding/);

    const obsolete = await agent.get("/assets/Notes-old.js")
      .set("Accept-Encoding", "br, gzip")
      .expect(404);
    expect(obsolete.headers["content-type"]).not.toMatch(/html/);
  });
});
