import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { createGm, createPlayer } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";

// The first bytes of a real PNG file: signature and the start of the IHDR chunk.
const PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);

let vault: string;
let savedVaultDir: string | undefined;

async function writeVaultFile(relative: string, content: string | Buffer): Promise<void> {
  const target = path.join(vault, ...relative.split("/"));
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, content);
}

beforeEach(async () => {
  savedVaultDir = process.env.NOTES_VAULT_DIR;
  vault = await fs.mkdtemp(path.join(os.tmpdir(), "vault-"));
  await writeVaultFile("Campaign/Session 1.md", "# Session 1\n");
  await writeVaultFile("Index.md", "# Index\n");
  await writeVaultFile(".obsidian/app.json", "{}");
  await writeVaultFile(".obsidian/workspace.md", "# Hidden\n");
  await writeVaultFile("maps/town.png", PNG_BYTES);
  process.env.NOTES_VAULT_DIR = vault;
});

afterEach(async () => {
  if (savedVaultDir === undefined) delete process.env.NOTES_VAULT_DIR;
  else process.env.NOTES_VAULT_DIR = savedVaultDir;
  await fs.rm(vault, { recursive: true, force: true });
});

test("a GM gets the tree with the vault's notes and images and without dot folders", async () => {
  const agent = createHttpAgent();
  const gm = await createGm();

  const response = await asToken(agent.get("/api/notes/tree"), gm.token).expect(200);

  expect(response.body).toEqual({
    configured: true,
    notes: [{ path: "Campaign/Session 1.md" }, { path: "Index.md" }],
    assets: ["maps/town.png"],
    truncated: false,
  });
});

test("a signed-in player is refused with 403 on every notes endpoint", async () => {
  const agent = createHttpAgent();
  const player = await createPlayer();

  for (const url of [
    "/api/notes/tree",
    "/api/notes/note?path=Index.md",
    "/api/notes/asset?path=maps/town.png",
  ]) {
    const response = await asToken(agent.get(url), player.token).expect(403);
    expect(response.body).toEqual({ message: expect.any(String) });
  }
});

test("an anonymous request is refused with 401", async () => {
  const agent = createHttpAgent();

  for (const url of [
    "/api/notes/tree",
    "/api/notes/note?path=Index.md",
    "/api/notes/asset?path=maps/town.png",
  ]) {
    const response = await agent.get(url).expect(401);
    expect(response.body).toEqual({ message: expect.any(String) });
  }
});

test("a GM reads a note and gets its text and a content hash", async () => {
  const agent = createHttpAgent();
  const gm = await createGm();

  const response = await asToken(agent.get("/api/notes/note"), gm.token)
    .query({ path: "Campaign/Session 1.md" })
    .expect(200);

  expect(response.body).toEqual({
    path: "Campaign/Session 1.md",
    content: "# Session 1\n",
    hash: createHash("sha256").update("# Session 1\n").digest("hex"),
  });
});

test('a note path containing ".." is a 400, and a missing note is a 404 with a message', async () => {
  const agent = createHttpAgent();
  const gm = await createGm();

  const escape = await asToken(agent.get("/api/notes/note"), gm.token)
    .query({ path: "Campaign/../Index.md" })
    .expect(400);
  expect(escape.body.message).toEqual(expect.any(String));

  const missing = await asToken(agent.get("/api/notes/note"), gm.token)
    .query({ path: "Campaign/Session 2.md" })
    .expect(404);
  expect(missing.body).toEqual({ message: "Note not found" });
});

test("with no vault configured the tree says so and a note request fails with 503", async () => {
  delete process.env.NOTES_VAULT_DIR;
  const agent = createHttpAgent();
  const gm = await createGm();

  const tree = await asToken(agent.get("/api/notes/tree"), gm.token).expect(200);
  expect(tree.body).toEqual({ configured: false, notes: [], assets: [], truncated: false });

  const note = await asToken(agent.get("/api/notes/note"), gm.token)
    .query({ path: "Index.md" })
    .expect(503);
  expect(note.body).toEqual({ message: expect.any(String) });
});

test("an image is served with an image content type, nosniff and a sandbox policy", async () => {
  const agent = createHttpAgent();
  const gm = await createGm();

  const response = await asToken(agent.get("/api/notes/asset"), gm.token)
    .query({ path: "maps/town.png" })
    .expect(200);

  expect(response.headers["content-type"]).toBe("image/png");
  expect(response.headers["x-content-type-options"]).toBe("nosniff");
  expect(response.headers["content-security-policy"]).toBe("sandbox");
  expect(response.headers["cache-control"]).toBe("private, max-age=0, must-revalidate");
  expect(Buffer.compare(response.body as Buffer, PNG_BYTES)).toBe(0);

  const partial = await asToken(agent.get("/api/notes/asset"), gm.token)
    .query({ path: "maps/town.png" })
    .set("Range", "bytes=0-7")
    .expect(206)
    .expect("Content-Type", "image/png")
    .expect("Content-Range", `bytes 0-7/${PNG_BYTES.length}`);
  expect(partial.body).toEqual(PNG_BYTES.subarray(0, 8));

  const unsatisfiable = await asToken(agent.get("/api/notes/asset"), gm.token)
    .query({ path: "maps/town.png" })
    .set("Range", `bytes=${PNG_BYTES.length}-`)
    .expect(416)
    .expect("Content-Type", /^application\/json\b/)
    .expect("Content-Range", `bytes */${PNG_BYTES.length}`);
  expect(unsatisfiable.body).toEqual({ message: expect.any(String) });
});

test("asking for a note as an asset, or an svg, is a 400", async () => {
  const agent = createHttpAgent();
  const gm = await createGm();
  await writeVaultFile("maps/icon.svg", "<svg xmlns=\"http://www.w3.org/2000/svg\"/>");

  for (const assetPath of ["Index.md", "maps/icon.svg"]) {
    const response = await asToken(agent.get("/api/notes/asset"), gm.token)
      .query({ path: assetPath })
      .expect(400);
    expect(response.body).toEqual({ message: expect.any(String) });
  }
});
