import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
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
    vaultId: expect.stringMatching(/^[a-f0-9]{64}$/),
    notes: [{ path: "Campaign/Session 1.md" }, { path: "Index.md" }],
    folders: ["Campaign", "maps"],
    assets: ["maps/town.png"],
    pdfs: [],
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
    "/api/notes/references",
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
    "/api/notes/references",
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
  expect(tree.body).toEqual({ configured: false, vaultId: null, notes: [], folders: [], assets: [], pdfs: [], truncated: false });

  const note = await asToken(agent.get("/api/notes/note"), gm.token)
    .query({ path: "Index.md" })
    .expect(503);
  expect(note.body).toEqual({ message: expect.any(String) });
});

test("a GM asks what changed on disk since the last answer, and bad requests are refused before anything is looked at", async () => {
  const agent = createHttpAgent();
  const gm = await createGm();
  const ask = (body: object, token = gm.token) => asToken(agent.post("/api/notes/changes"), token).send(body);

  const first = await ask({ open: ["Index.md"] }).expect(200);
  expect(first.body).toEqual({
    vaultId: expect.stringMatching(/^[a-f0-9]{64}$/), cursor: expect.any(String), changed: [], added: [], removed: [], rescan: true,
  });
  await writeVaultFile("Index.md", "# Changed in Obsidian\n");
  const second = await ask({ cursor: first.body.cursor, open: ["Index.md"] }).expect(200);
  expect(second.body).toMatchObject({ changed: ["Index.md"], added: [], removed: [], rescan: false });
  const third = await ask({ cursor: second.body.cursor, open: ["Index.md"] }).expect(200);
  expect(third.body).toMatchObject({ changed: [], rescan: false });

  // 40 long paths fit.
  await ask({ open: Array.from({ length: 40 }, (_, index) => `${"x".repeat(200)}/${"y".repeat(200)}/${index}.md`) }).expect(200);
  for (const body of [{}, { open: "Index.md" }, { open: ["../Index.md"] }, { open: [7] }, { open: [], cursor: 7 }, { open: Array(41).fill("Index.md") }]) {
    await ask(body).expect(400);
  }
  await ask({ open: [] }, (await createPlayer()).token).expect(403);
  await agent.post("/api/notes/changes").send({ open: [] }).expect(401);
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

test("a PDF is listed and served to the GM alone, in ranges too, and never from a hidden folder or outside the vault", async () => {
  const agent = createHttpAgent();
  const gm = await createGm();
  const pdf = Buffer.from("%PDF-1.4\n% made up\n%%EOF\n");
  await writeVaultFile("Rules/Core rules.PDF", pdf);
  await writeVaultFile("Rules/page.pdf", "<!doctype html><script>alert(1)</script>");
  await writeVaultFile(".obsidian/hidden.pdf", pdf);
  const outside = await fs.mkdtemp(path.join(os.tmpdir(), "outside-"));
  await fs.writeFile(path.join(outside, "secret.pdf"), pdf);
  await fs.symlink(path.join(outside, "secret.pdf"), path.join(vault, "Rules", "linked.pdf"));
  const ask = (assetPath: string, token = gm.token) =>
    asToken(agent.get("/api/notes/asset"), token).query({ path: assetPath });

  try {
    const tree = await asToken(agent.get("/api/notes/tree"), gm.token).expect(200);
    expect(tree.body).toMatchObject({ assets: ["maps/town.png"], pdfs: ["Rules/Core rules.PDF", "Rules/page.pdf"] });

    const whole = await ask("Rules/Core rules.PDF").buffer(true).expect(200).expect("Content-Type", "application/pdf");
    expect(whole.headers).toMatchObject({
      "x-content-type-options": "nosniff",
      "content-security-policy": "sandbox",
      "cache-control": "private, max-age=0, must-revalidate",
    });
    expect(whole.body).toEqual(pdf);
    const part = await ask("Rules/Core rules.PDF").set("Range", "bytes=0-4").expect(206)
      .expect("Content-Range", `bytes 0-4/${pdf.length}`);
    expect(part.body).toEqual(Buffer.from("%PDF-"));

    await agent.get("/api/notes/asset").query({ path: "Rules/Core rules.PDF" }).expect(401);
    await ask("Rules/Core rules.PDF", (await createPlayer()).token).expect(403);
    expect((await ask("Rules/page.pdf").expect(415)).body).toEqual({ message: "This file is not a PDF" });
    for (const refused of [".obsidian/hidden.pdf", "../secret.pdf", "Rules/linked.pdf", "Rules/gone.pdf"]) {
      const response = await ask(refused);
      expect([400, 403, 404]).toContain(response.status);
      expect(response.body).toEqual({ message: expect.any(String) });
    }
  } finally {
    await fs.rm(outside, { recursive: true, force: true });
  }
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

const hashOf = (content: string) => createHash("sha256").update(content).digest("hex");

const readIndex = () => fs.readFile(path.join(vault, "Index.md"), "utf8");

test("a GM saves a note over HTTP and reads the new text back", async () => {
  const agent = createHttpAgent();
  const gm = await createGm();
  const read = await asToken(agent.get("/api/notes/note"), gm.token)
    .query({ path: "Campaign/Session 1.md" })
    .expect(200);
  // Leading and trailing whitespace is content: it must arrive untrimmed.
  const content = "  # Session 1\r\n\r\nThe party arrives — late.  \r\n";

  const saved = await asToken(agent.put("/api/notes/note"), gm.token)
    .query({ path: "Campaign/Session 1.md" })
    .set("Content-Type", "text/markdown; charset=utf-8")
    .set("If-Match", `"${read.body.hash}"`)
    .send(content)
    .expect(200);
  const { historyProblem, ...note } = saved.body;
  expect(note).toEqual({ path: "Campaign/Session 1.md", content, hash: hashOf(content) });
  // Tests have no backup folder, so nothing is kept, and the answer says so.
  expect(historyProblem).toEqual(expect.any(String));

  const reread = await asToken(agent.get("/api/notes/note"), gm.token)
    .query({ path: "Campaign/Session 1.md" })
    .expect(200);
  expect(reread.body).toEqual(note);
});

test("a GM lists the versions of a note and reads one, and bad or foreign requests are refused", async () => {
  const agent = createHttpAgent();
  const gm = await createGm();
  const player = await createPlayer();
  const get = (url: string, query: object) => asToken(agent.get(`/api/notes${url}`), gm.token).query(query);
  const save = (content: string, before: string, query: object) => asToken(agent.put("/api/notes/note"), gm.token)
    .query({ path: "Index.md", ...query }).set("Content-Type", "text/markdown").set("If-Match", `"${hashOf(before)}"`).send(content);

  const none = await get("/versions", { path: "Index.md" }).expect(200);
  expect(none.body).toEqual({ versions: [], problem: expect.any(String) });

  const backups = await fs.mkdtemp(path.join(os.tmpdir(), "vault-versions-"));
  const savedBackupDir = process.env.NOTES_BACKUP_DIR;
  process.env.NOTES_BACKUP_DIR = backups;
  try {
    const first = await save("\uFEFFtwo\r\n", "# Index\n", { reason: "cue" }).expect(200);
    expect(first.body.historyProblem).toBeNull();
    await save("three", "\uFEFFtwo\r\n", {}).expect(200);
    await save("four", "three", { reason: "before-change" }).expect(400);
    await save("four", "three", { reason: ["save", "cue"] }).expect(400);
    await save("four", "another", {}).expect(412);

    const list = await get("/versions", { path: "Index.md" }).expect(200);
    expect(list.body).toEqual({
      problem: null,
      versions: [
        { id: expect.any(String), at: expect.any(String), reason: "save", size: 8, outside: false },
        { id: expect.any(String), at: expect.any(String), reason: "cue", size: 8, outside: false },
      ],
    });
    const { id } = list.body.versions[0];
    const text = await get(`/versions/${id}`, { path: "Index.md" }).expect(200);
    expect(text.body).toEqual({ id, content: "\uFEFFtwo\r\n" });

    await get("/versions", {}).expect(400);
    await get("/versions", { path: "../Index.md" }).expect(400);
    await get(`/versions/${id}`, { path: "Campaign/Session 1.md" }).expect(404);
    await get("/versions/..%2F..%2Fvault.json", { path: "Index.md" }).expect(404);
    for (const url of ["/versions", `/versions/${id}`]) {
      const request = () => agent.get(`/api/notes${url}`).query({ path: "Index.md" });
      await request().expect(401);
      await asToken(request(), player.token).expect(403);
    }
    // The first save started the day's backup.
    await vi.waitFor(async () => expect((await get("/backups", {})).body.running).toBeNull(), { timeout: 10_000 });
  } finally {
    process.env.NOTES_BACKUP_DIR = savedBackupDir;
    await fs.rm(backups, { recursive: true, force: true });
  }
});

test("a save without If-Match is refused with 428, and a save sent as JSON instead of text/markdown is a 400", async () => {
  const agent = createHttpAgent();
  const gm = await createGm();

  const unguarded = await asToken(agent.put("/api/notes/note"), gm.token)
    .query({ path: "Index.md" })
    .set("Content-Type", "text/markdown")
    .send("overwritten")
    .expect(428);
  expect(unguarded.body).toEqual({ message: expect.any(String) });

  const json = await asToken(agent.put("/api/notes/note"), gm.token)
    .query({ path: "Index.md" })
    .set("If-Match", `"${hashOf("# Index\n")}"`)
    .send({ content: "overwritten" })
    .expect(400);
  expect(json.body).toEqual({ message: expect.any(String) });

  await expect(readIndex()).resolves.toBe("# Index\n");
});

test("a player cannot save (403)", async () => {
  const agent = createHttpAgent();
  const player = await createPlayer();

  const response = await asToken(agent.put("/api/notes/note"), player.token)
    .query({ path: "Index.md" })
    .set("Content-Type", "text/markdown")
    .set("If-Match", `"${hashOf("# Index\n")}"`)
    .send("overwritten")
    .expect(403);
  expect(response.body).toEqual({ message: expect.any(String) });

  await expect(readIndex()).resolves.toBe("# Index\n");
});

test("a note saved over HTTP keeps its leading BOM byte for byte", async () => {
  const agent = createHttpAgent();
  const gm = await createGm();
  const content = "\uFEFF# Index\r\nWith a BOM.\r\n";

  await asToken(agent.put("/api/notes/note"), gm.token)
    .query({ path: "Index.md" })
    .set("Content-Type", "text/markdown; charset=utf-8")
    .set("If-Match", `"${hashOf("# Index\n")}"`)
    .send(content)
    .expect(200);

  const bytes = await fs.readFile(path.join(vault, "Index.md"));
  expect(bytes.equals(Buffer.from(content, "utf8"))).toBe(true);
});

test("a save over 1 MB is refused with 413 and the note is unchanged", async () => {
  const agent = createHttpAgent();
  const gm = await createGm();

  const response = await asToken(agent.put("/api/notes/note"), gm.token)
    .query({ path: "Index.md" })
    .set("Content-Type", "text/markdown")
    .set("If-Match", `"${hashOf("# Index\n")}"`)
    .send("x".repeat(1024 * 1024 + 1))
    .expect(413);
  expect(response.body).toEqual({ message: expect.any(String) });

  await expect(readIndex()).resolves.toBe("# Index\n");
});

// Complete, decodable 1x1 images.
const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);
const TINY_JPEG = Buffer.from(
  "/9j/4AAQSkZJRgABAgAAAQABAAD/2wBDAAgEBAQEBAUFBQUFBQYGBgYGBgYGBgYGBgYHBwcICAgHBwcGBgcHCAgICAkJCQgICAgJCQoKCgwMCwsODg4RERT/xABMAAEBAAAAAAAAAAAAAAAAAAAABgEBAQAAAAAAAAAAAAAAAAAABgcQAQAAAAAAAAAAAAAAAAAAAAARAQAAAAAAAAAAAAAAAAAAAAD/wAARCAABAAEDASIAAhEAAxEA/9oADAMBAAIRAxEAPwCLAE1/f//Z",
  "base64",
);

const vaultEntries = async () => (await fs.readdir(vault, { recursive: true })).sort();

test("the vault id stays the same across app instances and differs for another vault", async () => {
  const gm = await createGm();
  const first = await asToken(createHttpAgent().get("/api/notes/tree"), gm.token).expect(200);
  const restarted = await asToken(createHttpAgent().get("/api/notes/tree"), gm.token).expect(200);
  expect(restarted.body.vaultId).toBe(first.body.vaultId);
  expect(JSON.stringify(first.body)).not.toContain(path.basename(vault));

  const other = await fs.mkdtemp(path.join(os.tmpdir(), "vault-other-"));
  try {
    process.env.NOTES_VAULT_DIR = other;
    const otherTree = await asToken(createHttpAgent().get("/api/notes/tree"), gm.token).expect(200);
    expect(otherTree.body.vaultId).toMatch(/^[a-f0-9]{64}$/);
    expect(otherTree.body.vaultId).not.toBe(first.body.vaultId);
  } finally {
    await fs.rm(other, { recursive: true, force: true });
  }
});

test("a GM creates an empty note in an existing folder and reads it back", async () => {
  const agent = createHttpAgent();
  const gm = await createGm();
  const { vaultId } = (await asToken(agent.get("/api/notes/tree"), gm.token).expect(200)).body as { vaultId: string };

  const created = await asToken(agent.post("/api/notes/note"), gm.token)
    .send({ path: "Campaign/Finals.md", vaultId })
    .expect(201);
  expect(created.body).toEqual({ path: "Campaign/Finals.md", content: "", hash: hashOf("") });

  const read = await asToken(agent.get("/api/notes/note"), gm.token)
    .query({ path: "Campaign/Finals.md" })
    .expect(200);
  expect(read.body).toEqual(created.body);

  // The path is used exactly as sent: a leading space names a different file.
  const spaced = await asToken(agent.post("/api/notes/note"), gm.token).send({ path: " Index.md", vaultId }).expect(201);
  expect(spaced.body.path).toBe(" Index.md");
  await expect(readIndex()).resolves.toBe("# Index\n");
});

test("creating an existing note is a 409, a missing folder a 404, a bad path a 400, and nothing changes", async () => {
  const agent = createHttpAgent();
  const gm = await createGm();
  const before = await vaultEntries();
  const { vaultId } = (await asToken(agent.get("/api/notes/tree"), gm.token).expect(200)).body as { vaultId: string };

  const existing = await asToken(agent.post("/api/notes/note"), gm.token).send({ path: "Index.md", vaultId }).expect(409);
  expect(existing.body).toEqual({ message: expect.any(String), code: "exists" });
  await asToken(agent.post("/api/notes/note"), gm.token).send({ path: "Missing/New.md", vaultId }).expect(404);
  // A list from another vault writes nothing.
  await asToken(agent.post("/api/notes/note"), gm.token).send({ path: "New.md", vaultId: "0".repeat(64) }).expect(412);
  for (const body of [
    {}, { path: 5, vaultId }, { path: "New.md" }, { path: "Campaign/../New.md", vaultId },
    { path: ".obsidian/New.md", vaultId }, { path: "New.txt", vaultId },
  ]) {
    await asToken(agent.post("/api/notes/note"), gm.token).send(body).expect(400);
  }

  await expect(vaultEntries()).resolves.toEqual(before);
  await expect(readIndex()).resolves.toBe("# Index\n");
});

test("a GM pastes a PNG and a JPEG beside a note and the PNG is served back byte for byte", async () => {
  const agent = createHttpAgent();
  const gm = await createGm();

  const png = await asToken(agent.post("/api/notes/asset"), gm.token)
    .query({ note: "Campaign/Session 1.md" })
    .set("Content-Type", "image/png")
    .send(TINY_PNG)
    .expect(201);
  expect(png.body).toEqual({ path: expect.stringMatching(/^Campaign\/pasted-image-[\w-]+\.png$/) });

  const served = await asToken(agent.get("/api/notes/asset"), gm.token)
    .query({ path: png.body.path })
    .expect(200)
    .expect("Content-Type", "image/png");
  expect(Buffer.compare(served.body as Buffer, TINY_PNG)).toBe(0);

  const jpeg = await asToken(agent.post("/api/notes/asset"), gm.token)
    .query({ note: "Index.md" })
    .set("Content-Type", "image/jpeg; charset=binary")
    .send(TINY_JPEG)
    .expect(201);
  expect(jpeg.body).toEqual({ path: expect.stringMatching(/^pasted-image-[\w-]+\.jpg$/) });

  const tree = await asToken(agent.get("/api/notes/tree"), gm.token).expect(200);
  expect(tree.body.assets).toEqual(expect.arrayContaining([png.body.path, jpeg.body.path]));
});

test("a paste with an unsupported type is a 415, bad bytes a 400, over 8 MiB a 413, and leaves no file", async () => {
  const agent = createHttpAgent();
  const gm = await createGm();
  const before = await vaultEntries();
  const post = () => asToken(agent.post("/api/notes/asset"), gm.token).query({ note: "Index.md" });

  for (const type of ["image/gif", "image/svg+xml", "text/plain", "application/octet-stream"]) {
    const response = await post().set("Content-Type", type).send(TINY_PNG).expect(415);
    expect(response.body).toEqual({ message: expect.any(String) });
  }
  // Sent without setting a Content-Type: superagent declares none for a Buffer body.
  const untyped = await post().send(TINY_PNG).expect(415);
  expect(untyped.body).toEqual({ message: expect.any(String) });
  await post().set("Content-Type", "image/gif").send(Buffer.alloc(9 * 1024 * 1024)).expect(415);
  await post().set("Content-Type", "image/jpeg").send(TINY_PNG).expect(400);
  await post().set("Content-Type", "image/png").send(TINY_JPEG).expect(400);
  await post().set("Content-Type", "image/png").send(Buffer.alloc(0)).expect(400);
  await post().set("Content-Type", "image/png").send(TINY_PNG.subarray(0, 33)).expect(400);
  await post().set("Content-Type", "image/jpeg").send(TINY_JPEG.subarray(0, TINY_JPEG.length - 2)).expect(400);
  const tooLarge = await post()
    .set("Content-Type", "image/png")
    .send(Buffer.concat([TINY_PNG, Buffer.alloc(8 * 1024 * 1024)]))
    .expect(413);
  expect(tooLarge.body).toEqual({ message: expect.any(String) });

  await asToken(agent.post("/api/notes/asset"), gm.token)
    .query({ note: "Missing.md" })
    .set("Content-Type", "image/png")
    .send(TINY_PNG)
    .expect(404);
  for (const note of [".obsidian/workspace.md", "maps/town.png", ["Index.md", "Index.md"]]) {
    await asToken(agent.post("/api/notes/asset"), gm.token)
      .query({ note })
      .set("Content-Type", "image/png")
      .send(TINY_PNG)
      .expect(400);
  }

  await expect(vaultEntries()).resolves.toEqual(before);
});

test("a GM searches titles and text; hidden copies are not searched and oversized notes are counted as skipped", async () => {
  const agent = createHttpAgent();
  const gm = await createGm();
  await writeVaultFile("Campaign/Session 1.md", "# Session 1\r\nThe referee calls a halt.\r\n");
  await writeVaultFile("Referee.md", "# Rules\n");
  await writeVaultFile(".obsidian/referee copy.md", "The referee calls a halt.\n");
  await writeVaultFile("Huge.md", Buffer.concat([Buffer.from("referee\n"), Buffer.alloc(1024 * 1024, 0x61)]));

  const response = await asToken(agent.get("/api/notes/search"), gm.token).query({ q: " REFEREE " }).expect(200);

  expect(response.body).toEqual({
    hits: [
      { path: "Referee.md", line: 1, excerpt: "# Rules" },
      { path: "Campaign/Session 1.md", line: 2, excerpt: "The referee calls a halt." },
    ],
    truncated: false,
    skipped: 1,
  });
});

test("a search with a short, long or repeated query is a 400, and without a vault a 503", async () => {
  const agent = createHttpAgent();
  const gm = await createGm();

  for (const q of ["", " a ", "x".repeat(201), ["Index", "Session"], undefined]) {
    const response = await asToken(agent.get("/api/notes/search"), gm.token).query({ q }).expect(400);
    expect(response.body).toEqual({ message: expect.any(String) });
  }

  delete process.env.NOTES_VAULT_DIR;
  const unavailable = await asToken(agent.get("/api/notes/search"), gm.token).query({ q: "Index" }).expect(503);
  expect(unavailable.body).toEqual({ message: expect.any(String) });
});

test("players get 403 and anonymous callers 401 on create, paste and search, and nothing is written", async () => {
  const agent = createHttpAgent();
  const player = await createPlayer();
  const before = await vaultEntries();
  const requests = [
    () => agent.post("/api/notes/note").send({ path: "Campaign/Player.md" }),
    () => agent.post("/api/notes/asset").query({ note: "Index.md" }).set("Content-Type", "image/png").send(TINY_PNG),
    () => agent.get("/api/notes/search").query({ q: "Index" }),
  ];

  for (const request of requests) {
    const denied = await asToken(request(), player.token).expect(403);
    expect(denied.body).toEqual({ message: expect.any(String) });
    const anonymous = await request().expect(401);
    expect(anonymous.body).toEqual({ message: expect.any(String) });
  }

  await expect(vaultEntries()).resolves.toEqual(before);
});

test("an oversized JSON or form body sent to the paste route is refused by sign-in, role, then type, and nothing is written", async () => {
  const agent = createHttpAgent();
  const gm = await createGm();
  const player = await createPlayer();
  const before = await vaultEntries();
  const nineMiB = 9 * 1024 * 1024;
  const bodies = [
    { type: "application/json", body: `{"pad":"${"x".repeat(nineMiB)}"}` },
    { type: "application/x-www-form-urlencoded", body: `pad=${"x".repeat(nineMiB)}` },
  ];

  for (const { type, body } of bodies) {
    const post = () => agent.post("/api/notes/asset").query({ note: "Index.md" }).set("Content-Type", type);
    const anonymous = await post().send(body).expect(401);
    expect(anonymous.body).toEqual({ message: expect.any(String) });
    const denied = await asToken(post(), player.token).send(body).expect(403);
    expect(denied.body).toEqual({ message: expect.any(String) });
    const unsupported = await asToken(post(), gm.token).send(body).expect(415);
    expect(unsupported.body).toEqual({ message: expect.any(String) });
  }

  await expect(vaultEntries()).resolves.toEqual(before);
});

test("creating a note needs a JSON body: malformed JSON, a form or plain text is a 400, an oversized body a 413", async () => {
  const agent = createHttpAgent();
  const gm = await createGm();
  const player = await createPlayer();
  const before = await vaultEntries();
  const post = () => agent.post("/api/notes/note");

  const malformed = await asToken(post(), gm.token).set("Content-Type", "application/json").send('{"path": "New.md"').expect(400);
  expect(malformed.body).toEqual({ message: expect.any(String) });
  await asToken(post(), gm.token).type("form").send({ path: "Campaign/Form.md" }).expect(400);
  await asToken(post(), gm.token).set("Content-Type", "text/plain").send("Campaign/Text.md").expect(400);
  await asToken(post(), gm.token).expect(400);
  const tooLarge = await asToken(post(), gm.token)
    .set("Content-Type", "application/json")
    .send(JSON.stringify({ path: "New.md", pad: "x".repeat(64 * 1024) }))
    .expect(413);
  expect(tooLarge.body).toEqual({ message: expect.any(String) });

  // Sign-in and role are checked before the body is read.
  await post().set("Content-Type", "application/json").send('{"path": ').expect(401);
  await asToken(post(), player.token).set("Content-Type", "application/json").send('{"path": ').expect(403);
  await post().type("form").send({ path: "Campaign/Form.md" }).expect(401);
  await asToken(post(), player.token).type("form").send({ path: "Campaign/Form.md" }).expect(403);

  await expect(vaultEntries()).resolves.toEqual(before);
});

test("a GM gets every link in the saved notes, with hidden files left out, and unread notes counted", async () => {
  const agent = createHttpAgent();
  const gm = await createGm();
  await writeVaultFile("Index.md", "[[Session 1#Session 1]] then [[Session 1#Finale]]\r\n![[town.png]] [[workspace]] [[Huge#Top]]\r\n");
  await writeVaultFile("Campaign/Session 1.md", "# Session 1\n[[Index]] and [[Index]] again\n");
  await writeVaultFile(".obsidian/hidden.md", "[[Index]]\n");
  await writeVaultFile("Huge.md", Buffer.concat([Buffer.from("[[Index]]\n"), Buffer.alloc(1024 * 1024, 0x61)]));

  const response = await asToken(agent.get("/api/notes/references"), gm.token).expect(200);
  const tree = await asToken(agent.get("/api/notes/tree"), gm.token).expect(200);

  const first = "[[Session 1#Session 1]] then [[Session 1#Finale]]";
  const second = "![[town.png]] [[workspace]] [[Huge#Top]]";
  const back = "[[Index]] and [[Index]] again";
  const session = { path: "Campaign/Session 1.md", line: 2, syntax: "wikilink", kind: "note", target: "Index", status: "resolved", resolved: "Index.md", excerpt: back };
  const linked = { path: "Index.md", line: 1, syntax: "wikilink", kind: "note", target: "Session 1", resolved: "Campaign/Session 1.md", excerpt: first };
  expect(response.body).toEqual({
    vaultId: tree.body.vaultId,
    references: [
      session,
      session,
      { ...linked, fragment: "Session 1", status: "resolved" },
      { ...linked, fragment: "Finale", status: "missing-anchor" },
      { path: "Index.md", line: 2, syntax: "embed", kind: "image", target: "town.png", status: "resolved", resolved: "maps/town.png", excerpt: second },
      { path: "Index.md", line: 2, syntax: "wikilink", kind: "note", target: "workspace", status: "missing", excerpt: second },
      { path: "Index.md", line: 2, syntax: "wikilink", kind: "note", target: "Huge", fragment: "Top", status: "unchecked", resolved: "Huge.md", excerpt: second },
    ],
    unsupported: [],
    complete: false,
    omittedNotes: 0,
    unlistedFolders: 0,
    skippedNotes: 1,
  });
});
