import { createHash } from "node:crypto";
import fs, { chmod, lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { MAX_NOTE_BYTES } from "shared/domain/notes/vaultPath.js";
import { createNote, createNoteAsset, listVault, readNote, resolveAsset, writeNote } from "./vaultStore.js";

async function canCreateSymlinks(): Promise<boolean> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "vault-probe-"));
  try {
    await writeFile(path.join(dir, "target"), "");
    await symlink(path.join(dir, "target"), path.join(dir, "link"));
    return true;
  } catch {
    return false;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const symlinksUnavailable = !(await canCreateSymlinks());

const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

// Complete, decodable 1x1 images.
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);
const JPEG = Buffer.from(
  "/9j/4AAQSkZJRgABAgAAAQABAAD/2wBDAAgEBAQEBAUFBQUFBQYGBgYGBgYGBgYGBgYHBwcICAgHBwcGBgcHCAgICAkJCQgICAgJCQoKCgwMCwsODg4RERT/xABMAAEBAAAAAAAAAAAAAAAAAAAABgEBAQAAAAAAAAAAAAAAAAAABgcQAQAAAAAAAAAAAAAAAAAAAAARAQAAAAAAAAAAAAAAAAAAAAD/wAARCAABAAEDASIAAhEAAxEA/9oADAMBAAIRAxEAPwCLAE1/f//Z",
  "base64",
);
/** The offset just past the JPEG's SOS segment header, where its entropy-coded data starts. */
const JPEG_SCAN_DATA = JPEG.indexOf(Buffer.from([0xff, 0xda])) + 2 + JPEG.readUInt16BE(JPEG.indexOf(Buffer.from([0xff, 0xda])) + 2);
const pastedName = /^pasted-image-\d{8}-\d{6}-[a-f0-9]{8}\.(png|jpg)$/;
const canDenyReads = typeof process.getuid === "function" && process.getuid() !== 0;

describe("vault store writes", () => {
  let base: string;
  let vault: string;
  let outside: string;
  let savedVaultDir: string | undefined;

  async function put(rel: string, content: string | Buffer, root = vault): Promise<string> {
    const abs = path.join(root, ...rel.split("/"));
    await mkdir(path.dirname(abs), { recursive: true });
    await writeFile(abs, content);
    return abs;
  }

  const entries = async (root = vault) => (await readdir(root, { recursive: true })).sort();
  /** Creates in the vault the tree would name now. */
  const create = async (notePath: string) => createNote(notePath, (await listVault()).vaultId!);

  beforeEach(async () => {
    savedVaultDir = process.env.NOTES_VAULT_DIR;
    base = await mkdtemp(path.join(os.tmpdir(), "vault-"));
    vault = path.join(base, "vault");
    outside = path.join(base, "outside");
    await mkdir(vault);
    await mkdir(outside);
    process.env.NOTES_VAULT_DIR = vault;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    if (savedVaultDir === undefined) delete process.env.NOTES_VAULT_DIR;
    else process.env.NOTES_VAULT_DIR = savedVaultDir;
    await rm(base, { recursive: true, force: true });
  });

  test("saving with the hash from the last read replaces the note and returns the new text and hash", async () => {
    const file = await put("campaign/Session 1.md", "# Session 1\n");
    const read = await readNote("campaign/Session 1.md");

    const saved = await writeNote("campaign/Session 1.md", "# Session 1\nThe party rests.\n", read.hash);

    expect(saved).toEqual({
      path: "campaign/Session 1.md",
      content: "# Session 1\nThe party rests.\n",
      hash: sha256("# Session 1\nThe party rests.\n"),
    });
    await expect(readFile(file, "utf8")).resolves.toBe("# Session 1\nThe party rests.\n");
  });

  test("saving with an out-of-date hash is refused with 412 and the file keeps the other writer's text", async () => {
    const file = await put("note.md", "opened in the app\n");
    const read = await readNote("note.md");
    await writeFile(file, "saved by Obsidian\n");

    await expect(writeNote("note.md", "saved by the app\n", read.hash)).rejects.toMatchObject({
      statusCode: 412,
    });
    await expect(readFile(file, "utf8")).resolves.toBe("saved by Obsidian\n");
  });

  test("what another program saves while the replaced text is being kept is not lost", async () => {
    const target = path.join(vault, "Kept.md");
    await writeFile(target, "old");
    const { hash } = await readNote("Kept.md");
    const kept: string[] = [];
    const saving = writeNote("Kept.md", "mine", hash, async replaced => {
      kept.push(replaced.toString("utf8"));
      await writeFile(target, "from Obsidian");
    });
    await expect(saving).rejects.toMatchObject({ statusCode: 412 });
    expect(kept).toEqual(["old"]);
    expect(await readFile(target, "utf8")).toBe("from Obsidian");
  });

  test("a note that is not valid UTF-8 is refused with 422 and its bytes are unchanged", async () => {
    // "Café naïve" in Latin-1: é and ï are single bytes that are not valid UTF-8.
    const latin1 = Buffer.from([0x43, 0x61, 0x66, 0xe9, 0x20, 0x6e, 0x61, 0xef, 0x76, 0x65, 0x0a]);
    const file = path.join(vault, "old.md");
    await writeFile(file, latin1);
    const read = await readNote("old.md");

    await expect(writeNote("old.md", `${read.content}%%ttrpg Go :: sfx:1%%\n`, read.hash)).rejects.toMatchObject({
      statusCode: 422,
    });
    expect((await readFile(file)).equals(latin1)).toBe(true);
    expect((await entries()).filter(name => name.endsWith(".tmp"))).toEqual([]);
  });

  test("saving a note that does not exist is a 404 and creates no file", async () => {
    await put("campaign/other.md", "other\n");
    const before = await entries();

    for (const missing of ["campaign/new.md", "no-such-folder/new.md"]) {
      await expect(writeNote(missing, "text", sha256(""))).rejects.toMatchObject({ statusCode: 404 });
    }
    await expect(entries()).resolves.toEqual(before);
  });

  test("Windows line endings and a BOM are stored exactly as sent", async () => {
    const file = await put("note.md", "old\n");
    const text = "\uFEFF# Session 3\r\nThe party arrives.  \r\nmixed\n";

    const saved = await writeNote("note.md", text, sha256("old\n"));

    expect(await readFile(file)).toEqual(Buffer.from(text, "utf8"));
    expect(saved.content).toBe(text);
    await expect(readNote("note.md")).resolves.toEqual(saved);
  });

  test("no temporary file is left in the folder after a successful or a refused save", async () => {
    const file = await put("campaign/note.md", "first\n");
    const untouched = await entries();

    await writeNote("campaign/note.md", "second\n", sha256("first\n"));
    await expect(entries()).resolves.toEqual(untouched);

    await expect(writeNote("campaign/note.md", "third\n", sha256("first\n"))).rejects.toMatchObject({
      statusCode: 412,
    });
    await expect(entries()).resolves.toEqual(untouched);

    // Another writer saves after the first check, while the temp file exists.
    const chmod = fs.chmod;
    vi.spyOn(fs, "chmod").mockImplementationOnce(async (target, mode) => {
      await writeFile(file, "saved by Obsidian\n");
      await chmod(target, mode);
    });
    await expect(writeNote("campaign/note.md", "third\n", sha256("second\n"))).rejects.toMatchObject({
      statusCode: 412,
    });
    await expect(entries()).resolves.toEqual(untouched);
    await expect(readFile(file, "utf8")).resolves.toBe("saved by Obsidian\n");

    const failure = new Error("rename failed");
    vi.spyOn(fs, "rename").mockRejectedValueOnce(failure);
    await expect(writeNote("campaign/note.md", "third\n", sha256("saved by Obsidian\n"))).rejects.toBe(
      failure,
    );
    await expect(entries()).resolves.toEqual(untouched);
    await expect(readFile(file, "utf8")).resolves.toBe("saved by Obsidian\n");
  });

  test("a note over 1 MB is refused with 413 and the file is unchanged", async () => {
    const file = await put("note.md", "small\n");
    // Two bytes per character: over the byte limit while under it in characters.
    const tooLarge = "é".repeat(MAX_NOTE_BYTES / 2) + "a";

    await expect(writeNote("note.md", tooLarge, sha256("small\n"))).rejects.toMatchObject({
      statusCode: 413,
    });
    await expect(readFile(file, "utf8")).resolves.toBe("small\n");
  });

  test("paths with \"..\", a dot folder, a non-note extension, or a symlink out of the vault are refused", async () => {
    const original = "original\n";
    const secret = await put("secret.md", original, outside);
    const refused: { notePath: string; file: string; status: number }[] = [
      { notePath: "../outside/secret.md", file: secret, status: 400 },
      { notePath: ".obsidian/workspace.md", file: await put(".obsidian/workspace.md", original), status: 400 },
      { notePath: "campaign/data.json", file: await put("campaign/data.json", original), status: 400 },
    ];
    if (!symlinksUnavailable) {
      await symlink(secret, path.join(vault, "leak.md"));
      await symlink(outside, path.join(vault, "linked"));
      refused.push(
        { notePath: "leak.md", file: secret, status: 404 },
        { notePath: "linked/secret.md", file: secret, status: 404 },
      );
    }

    for (const { notePath, file, status } of refused) {
      // The hash matches the target, so only the path can be the reason.
      await expect(writeNote(notePath, "overwritten", sha256(original))).rejects.toMatchObject({
        statusCode: status,
      });
      await expect(readFile(file, "utf8")).resolves.toBe(original);
    }
  });

  describe("creating a note", () => {
    test("creates an empty note at the root or in an existing folder and returns it with the empty-content hash", async () => {
      await mkdir(path.join(vault, "Prep"));

      for (const notePath of ["Finals.md", "Prep/Finals.md"]) {
        const created = await create(notePath);

        expect(created).toEqual({ path: notePath, content: "", hash: sha256("") });
        await expect(readNote(notePath)).resolves.toEqual(created);
      }
      await expect(listVault()).resolves.toMatchObject({ notes: [{ path: "Finals.md" }, { path: "Prep/Finals.md" }] });
    });

    test("two creates of the same path at once give one note and one 409", async () => {
      await mkdir(path.join(vault, "Prep"));

      const results = await Promise.allSettled([create("Prep/Race.md"), create("Prep/Race.md")]);

      expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
      const [rejected] = results.filter(result => result.status === "rejected");
      expect(rejected).toMatchObject({ reason: { statusCode: 409 } });
      await expect(readFile(path.join(vault, "Prep/Race.md"))).resolves.toEqual(Buffer.alloc(0));
    });

    test("an existing note, folder or symlink at the name is a 409 and keeps its bytes", async () => {
      const existing = await put("Prep/Finals.md", "# Finals\nRound one.\n");
      await mkdir(path.join(vault, "Prep/Folder.md"));
      const conflicts = ["Prep/Finals.md", "Prep/Folder.md"];
      const secret = await put("secret.md", "outside\n", outside);
      if (!symlinksUnavailable) {
        await symlink(secret, path.join(vault, "Prep/Link.md"));
        await symlink(path.join(outside, "missing.md"), path.join(vault, "Prep/Dangling.md"));
        conflicts.push("Prep/Link.md", "Prep/Dangling.md");
      }
      const before = await entries();

      for (const notePath of conflicts) {
        await expect(create(notePath)).rejects.toMatchObject({ statusCode: 409 });
      }
      await expect(readFile(existing, "utf8")).resolves.toBe("# Finals\nRound one.\n");
      await expect(readFile(secret, "utf8")).resolves.toBe("outside\n");
      await expect(entries()).resolves.toEqual(before);
      await expect(entries(outside)).resolves.toEqual(["secret.md"]);
    });

    test("a missing folder, a file used as a folder, or a hidden or outside folder is a 404 and creates nothing", async () => {
      await put("Index.md", "# Index\n");
      await put(".obsidian/app.json", "{}");
      const refused = ["Missing/New.md", "Index.md/New.md"];
      if (!symlinksUnavailable) {
        await symlink(outside, path.join(vault, "Linked"));
        await symlink(path.join(vault, ".obsidian"), path.join(vault, "Config"));
        refused.push("Linked/New.md", "Config/New.md");
      }
      const before = await entries();

      for (const notePath of refused) {
        await expect(create(notePath)).rejects.toMatchObject({ statusCode: 404 });
      }
      await expect(entries()).resolves.toEqual(before);
      await expect(entries(outside)).resolves.toEqual([]);
    });

    test.skipIf(symlinksUnavailable)("a folder reached through a directory symlink deeper in the path is a 404, even when it leads back inside", async () => {
      const finals = await put("Prep/Finals.md", "# Finals\n");
      await put(".trash/Sub/Old.md", "# Old\n");
      // Out of the vault and back in: Out -> outside, outside/Back -> vault/Prep.
      await symlink(outside, path.join(vault, "Out"));
      await symlink(path.join(vault, "Prep"), path.join(outside, "Back"));
      // A visible alias of a visible folder, which the tree never walks.
      await symlink(path.join(vault, "Prep"), path.join(vault, "Alias"));
      // A hidden folder reached from inside a visible one.
      await symlink(path.join(vault, ".trash"), path.join(vault, "Prep", "Deep"));
      const before = await entries();
      const outsideBefore = await entries(outside);

      for (const notePath of ["Out/Back/New.md", "Alias/New.md", "Prep/Deep/Sub/New.md"]) {
        await expect(create(notePath)).rejects.toMatchObject({ statusCode: 404 });
        await expect(createNoteAsset(notePath.replace("New.md", "Finals.md"), "image/png", PNG)).rejects.toMatchObject({
          statusCode: 404,
        });
      }
      await expect(entries()).resolves.toEqual(before);
      await expect(entries(outside)).resolves.toEqual(outsideBefore);
      await expect(readFile(finals, "utf8")).resolves.toBe("# Finals\n");
      expect((await listVault()).notes.map(note => note.path)).toEqual(["Prep/Finals.md"]);
    });

    test.skipIf(symlinksUnavailable)("a configured vault root that is itself a symlink still accepts new notes", async () => {
      await mkdir(path.join(vault, "Prep"));
      process.env.NOTES_VAULT_DIR = path.join(base, "vault-link");
      await symlink(vault, process.env.NOTES_VAULT_DIR);

      await expect(create("Prep/New.md")).resolves.toMatchObject({ path: "Prep/New.md" });
      await expect(readFile(path.join(vault, "Prep/New.md"))).resolves.toEqual(Buffer.alloc(0));
    });

    test.skipIf(symlinksUnavailable)("a folder replaced by a symlink while its path is being checked is a 404 and nothing is written", async () => {
      const finals = await put("Prep/Deep/Finals.md", "# Finals\n");
      await mkdir(path.join(outside, "Deep"));
      const lstatOf = fs.lstat;
      let swapped = false;
      vi.spyOn(fs, "lstat").mockImplementation(async (target, options) => {
        // Once Prep has been checked, replace it with a symlink to a look-alike outside the vault.
        if (!swapped && String(target) === path.join(vault, "Prep", "Deep")) {
          swapped = true;
          await fs.rename(path.join(vault, "Prep"), path.join(vault, "Prep-old"));
          await symlink(outside, path.join(vault, "Prep"));
        }
        return lstatOf(target, options);
      });

      await expect(create("Prep/Deep/New.md")).rejects.toMatchObject({ statusCode: 404 });

      expect(swapped).toBe(true);
      await expect(entries(outside)).resolves.toEqual(["Deep"]);
      await expect(readdir(path.join(vault, "Prep-old", "Deep"))).resolves.toEqual(["Finals.md"]);
      await expect(readFile(path.join(vault, "Prep-old", "Deep", "Finals.md"), "utf8")).resolves.toBe("# Finals\n");
      expect(finals).toBe(path.join(vault, "Prep", "Deep", "Finals.md"));
    });

    test("a path that is not a note path, or under a dot folder, is a 400 and creates nothing", async () => {
      await put(".obsidian/app.json", "{}");
      const before = await entries();

      for (const bad of ["../outside/New.md", ".obsidian/New.md", "Prep/New.txt", "/abs.md", "New.md ", "Prep\\New.md"]) {
        await expect(create(bad)).rejects.toMatchObject({ statusCode: 400 });
      }
      await expect(entries()).resolves.toEqual(before);
      await expect(entries(outside)).resolves.toEqual([]);
    });
  });

  test("a create that names another vault is a 412 and writes nothing in either vault", async () => {
    const other = path.join(base, "other");
    await mkdir(path.join(other, "Prep"), { recursive: true });
    await mkdir(path.join(vault, "Prep"));
    const { vaultId } = await listVault();
    process.env.NOTES_VAULT_DIR = other;

    await expect(createNote("Prep/New.md", vaultId!)).rejects.toMatchObject({ statusCode: 412 });
    await expect(entries()).resolves.toEqual(["Prep"]);
    await expect(entries(other)).resolves.toEqual(["Prep"]);
  });

  describe("pasting an image", () => {
    test("stores PNG and JPEG bytes unchanged beside the note under a new name and lists them as assets", async () => {
      await put("Prep/Finals.md", "# Finals\n");
      await put("Index.md", "# Index\n");

      const png = await createNoteAsset("Prep/Finals.md", "image/png", PNG);
      const jpeg = await createNoteAsset("Index.md", "image/jpeg", JPEG);

      expect(png.path.startsWith("Prep/")).toBe(true);
      expect(path.posix.basename(png.path)).toMatch(pastedName);
      expect(png.path.endsWith(".png")).toBe(true);
      expect(jpeg.path).toMatch(pastedName);
      expect(jpeg.path.endsWith(".jpg")).toBe(true);
      for (const [asset, bytes] of [[png, PNG], [jpeg, JPEG]] as const) {
        const { absolutePath } = await resolveAsset(asset.path);
        await expect(readFile(absolutePath)).resolves.toEqual(bytes);
      }
      const tree = await listVault();
      expect([...tree.assets].sort()).toEqual([jpeg.path, png.path].sort());
      expect((await entries()).filter(name => name.endsWith(".tmp"))).toEqual([]);
    });

    test("an unsupported type is a 415, malformed or mismatched bytes a 400, and an image over 8 MiB a 413, leaving no file", async () => {
      await put("Prep/Finals.md", "# Finals\n");
      const before = await entries();
      const oversized = Buffer.concat([PNG, Buffer.alloc(8 * 1024 * 1024)]);
      const cases: { type: string; bytes: Buffer; status: number }[] = [
        { type: "image/gif", bytes: Buffer.from("GIF89a"), status: 415 },
        { type: "image/svg+xml", bytes: Buffer.from("<svg/>"), status: 415 },
        { type: "text/plain", bytes: PNG, status: 415 },
        { type: "image/png", bytes: Buffer.alloc(0), status: 400 },
        { type: "image/png", bytes: JPEG, status: 400 },
        { type: "image/jpeg", bytes: PNG, status: 400 },
        { type: "image/png", bytes: PNG.subarray(0, 16), status: 400 },
        { type: "image/jpeg", bytes: JPEG.subarray(0, 3), status: 400 },
        { type: "image/jpeg", bytes: Buffer.from([0xff, 0xd8, 0xff, 0xe0]), status: 400 },
        { type: "image/png", bytes: oversized, status: 413 },
      ];

      for (const { type, bytes, status } of cases) {
        await expect(createNoteAsset("Prep/Finals.md", type, bytes)).rejects.toMatchObject({ statusCode: status });
      }
      await expect(entries()).resolves.toEqual(before);
    });

    test("a real PNG or JPEG cut off after its header or part way through is a 400 and leaves the folder unchanged", async () => {
      await put("Prep/Finals.md", "# Finals\n");
      const before = await entries();
      const pngHeader = 8 + 25; // signature and the whole IHDR chunk
      const cases: { type: string; bytes: Buffer }[] = [
        { type: "image/png", bytes: PNG.subarray(0, pngHeader) },
        { type: "image/png", bytes: PNG.subarray(0, pngHeader + 10) },
        { type: "image/png", bytes: PNG.subarray(0, PNG.length - 6) },
        { type: "image/png", bytes: PNG.subarray(0, PNG.length - 12) },
        { type: "image/png", bytes: Buffer.concat([PNG, Buffer.from("trailing")]) },
        { type: "image/jpeg", bytes: JPEG.subarray(0, 20) },
        { type: "image/jpeg", bytes: JPEG.subarray(0, JPEG_SCAN_DATA) },
        { type: "image/jpeg", bytes: JPEG.subarray(0, JPEG_SCAN_DATA + 3) },
        { type: "image/jpeg", bytes: JPEG.subarray(0, JPEG.length - 2) },
        { type: "image/jpeg", bytes: JPEG.subarray(0, JPEG.length - 1) },
      ];
      // A flipped byte in the IHDR data no longer matches its CRC.
      const corrupt = Buffer.from(PNG);
      corrupt[20] ^= 0xff;
      cases.push({ type: "image/png", bytes: corrupt });

      for (const { type, bytes } of cases) {
        await expect(createNoteAsset("Prep/Finals.md", type, bytes)).rejects.toMatchObject({ statusCode: 400 });
      }
      await expect(entries()).resolves.toEqual(before);
    });

    test("a missing, hidden, outside or folder note is refused and nothing is written", async () => {
      await put(".obsidian/workspace.md", "# Hidden\n");
      await mkdir(path.join(vault, "Folder.md"));
      const refused: { notePath: string; status: number }[] = [
        { notePath: "Missing.md", status: 404 },
        { notePath: "Folder.md", status: 404 },
        { notePath: ".obsidian/workspace.md", status: 400 },
        { notePath: "../outside/secret.md", status: 400 },
      ];
      const secret = await put("secret.md", "outside\n", outside);
      if (!symlinksUnavailable) {
        await symlink(secret, path.join(vault, "Leak.md"));
        await symlink(outside, path.join(vault, "Linked"));
        refused.push({ notePath: "Leak.md", status: 404 }, { notePath: "Linked/secret.md", status: 404 });
      }
      const before = await entries();

      for (const { notePath, status } of refused) {
        await expect(createNoteAsset(notePath, "image/png", PNG)).rejects.toMatchObject({ statusCode: status });
      }
      await expect(entries()).resolves.toEqual(before);
      await expect(entries(outside)).resolves.toEqual(["secret.md"]);
    });

    test.skipIf(!canDenyReads)("a note the server cannot read is refused with 404", async () => {
      const note = await put("Locked.md", "# Locked\n");
      await chmod(note, 0o000);
      const before = await entries();

      await expect(createNoteAsset("Locked.md", "image/png", PNG)).rejects.toMatchObject({ statusCode: 404 });
      await expect(entries()).resolves.toEqual(before);
    });

    test("a name taken in the meantime is never replaced: another name is chosen", async () => {
      await put("Index.md", "# Index\n");
      const link = fs.link;
      let taken: string | undefined;
      vi.spyOn(fs, "link").mockImplementation(async (existing, target) => {
        if (taken === undefined) {
          taken = String(target);
          await writeFile(taken, "someone else's file");
        }
        return link(existing, target);
      });

      const asset = await createNoteAsset("Index.md", "image/png", PNG);

      expect(taken).toBeDefined();
      expect(path.join(vault, asset.path)).not.toBe(taken);
      await expect(readFile(taken ?? "", "utf8")).resolves.toBe("someone else's file");
      await expect(readFile(path.join(vault, asset.path))).resolves.toEqual(PNG);
      expect((await entries()).filter(name => name.endsWith(".tmp"))).toEqual([]);
    });

    test("a failure while publishing leaves neither the image nor its temp file", async () => {
      await put("Index.md", "# Index\n");
      const before = await entries();
      const failure = new Error("disk full");
      vi.spyOn(fs, "link").mockRejectedValueOnce(failure);

      await expect(createNoteAsset("Index.md", "image/png", PNG)).rejects.toBe(failure);
      await expect(entries()).resolves.toEqual(before);
    });

    test.skipIf(symlinksUnavailable)("a symlink planted at the chosen name is never followed or replaced", async () => {
      await put("Index.md", "# Index\n");
      const link = fs.link;
      const secret = await put("secret.png", "outside", outside);
      let planted: string | undefined;
      vi.spyOn(fs, "link").mockImplementation(async (existing, target) => {
        if (planted === undefined) {
          planted = String(target);
          await symlink(secret, planted);
        }
        return link(existing, target);
      });

      const asset = await createNoteAsset("Index.md", "image/png", PNG);

      await expect(readFile(secret, "utf8")).resolves.toBe("outside");
      expect((await lstat(planted ?? "")).isSymbolicLink()).toBe(true);
      await expect(readFile(path.join(vault, asset.path))).resolves.toEqual(PNG);
    });

    test("a temp name that is already taken keeps its bytes and the upload uses a fresh temp name", async () => {
      await put("Index.md", "# Index\n");
      const open = fs.open;
      let occupied: string | undefined;
      vi.spyOn(fs, "open").mockImplementation(async (target, flags, mode) => {
        if (occupied === undefined && path.basename(String(target)).startsWith(".pasted-image.")) {
          occupied = String(target);
          await writeFile(occupied, "another upload's bytes");
        }
        return open(target, flags, mode);
      });

      const asset = await createNoteAsset("Index.md", "image/png", PNG);

      expect(occupied).toBeDefined();
      await expect(readFile(occupied ?? "", "utf8")).resolves.toBe("another upload's bytes");
      await expect(readFile(path.join(vault, asset.path))).resolves.toEqual(PNG);
      expect((await entries()).filter(name => name.endsWith(".tmp"))).toEqual([path.basename(occupied ?? "")]);
    });

    test("a write that fails part way removes only this upload's temp file", async () => {
      await put("Index.md", "# Index\n");
      const before = await entries();
      const open = fs.open;
      const failure = new Error("disk full");
      vi.spyOn(fs, "open").mockImplementationOnce(async (target, flags, mode) => {
        const handle = await open(target, flags, mode);
        const writeFileOf = handle.writeFile.bind(handle);
        vi.spyOn(handle, "writeFile").mockImplementationOnce(async () => {
          await writeFileOf(PNG.subarray(0, 10));
          throw failure;
        });
        return handle;
      });

      await expect(createNoteAsset("Index.md", "image/png", PNG)).rejects.toBe(failure);
      await expect(entries()).resolves.toEqual(before);
    });

    test("two uploads beside the same note at once both succeed with their own bytes", async () => {
      await put("Prep/Finals.md", "# Finals\n");

      const [png, jpeg] = await Promise.all([
        createNoteAsset("Prep/Finals.md", "image/png", PNG),
        createNoteAsset("Prep/Finals.md", "image/jpeg", JPEG),
      ]);

      expect(png.path).not.toBe(jpeg.path);
      await expect(readFile(path.join(vault, png.path))).resolves.toEqual(PNG);
      await expect(readFile(path.join(vault, jpeg.path))).resolves.toEqual(JPEG);
      expect((await entries()).filter(name => name.endsWith(".tmp"))).toEqual([]);
    });

    test.skipIf(symlinksUnavailable)("a folder replaced while the image is written is a 404: nothing is published there or outside", async () => {
      const finals = await put("Prep/Finals.md", "# Finals\n");
      const keep = await put("keep.md", "outside\n", outside);
      const open = fs.open;
      vi.spyOn(fs, "open").mockImplementationOnce(async (target, flags, mode) => {
        const handle = await open(target, flags, mode);
        await fs.rename(path.join(vault, "Prep"), path.join(vault, "Prep-old"));
        await symlink(outside, path.join(vault, "Prep"));
        return handle;
      });

      await expect(createNoteAsset("Prep/Finals.md", "image/png", PNG)).rejects.toMatchObject({ statusCode: 404 });

      await expect(entries(outside)).resolves.toEqual(["keep.md"]);
      await expect(readFile(keep, "utf8")).resolves.toBe("outside\n");
      // The moved folder keeps its note; only the hidden temp, no longer provably ours, stays there.
      const moved = await readdir(path.join(vault, "Prep-old"));
      expect(moved.filter(name => !name.endsWith(".tmp"))).toEqual(["Finals.md"]);
      expect(moved.filter(name => name.endsWith(".tmp")).length).toBeLessThanOrEqual(1);
      await expect(readFile(path.join(vault, "Prep-old", "Finals.md"), "utf8")).resolves.toBe("# Finals\n");
      expect(finals).toBe(path.join(vault, "Prep", "Finals.md"));
      expect((await listVault()).assets).toEqual([]);
    });

    test("a folder replaced by another real folder while the image is written is a 404 and the new folder stays empty", async () => {
      await put("Prep/Finals.md", "# Finals\n");
      const open = fs.open;
      vi.spyOn(fs, "open").mockImplementationOnce(async (target, flags, mode) => {
        const handle = await open(target, flags, mode);
        await fs.rename(path.join(vault, "Prep"), path.join(vault, "Prep-old"));
        await mkdir(path.join(vault, "Prep"));
        return handle;
      });

      await expect(createNoteAsset("Prep/Finals.md", "image/png", PNG)).rejects.toMatchObject({ statusCode: 404 });

      await expect(readdir(path.join(vault, "Prep"))).resolves.toEqual([]);
      const moved = await readdir(path.join(vault, "Prep-old"));
      expect(moved.filter(name => !name.endsWith(".tmp"))).toEqual(["Finals.md"]);
      await expect(readFile(path.join(vault, "Prep-old", "Finals.md"), "utf8")).resolves.toBe("# Finals\n");
    });
  });
});
