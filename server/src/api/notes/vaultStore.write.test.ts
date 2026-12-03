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

// A complete 1x1 PNG and the opening bytes of a JPEG (SOI and an APP0 marker).
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0xff, 0xd9]);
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
        const created = await createNote(notePath);

        expect(created).toEqual({ path: notePath, content: "", hash: sha256("") });
        await expect(readNote(notePath)).resolves.toEqual(created);
      }
      await expect(listVault()).resolves.toMatchObject({ notes: [{ path: "Finals.md" }, { path: "Prep/Finals.md" }] });
    });

    test("two creates of the same path at once give one note and one 409", async () => {
      await mkdir(path.join(vault, "Prep"));

      const results = await Promise.allSettled([createNote("Prep/Race.md"), createNote("Prep/Race.md")]);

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
        await expect(createNote(notePath)).rejects.toMatchObject({ statusCode: 409 });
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
        await expect(createNote(notePath)).rejects.toMatchObject({ statusCode: 404 });
      }
      await expect(entries()).resolves.toEqual(before);
      await expect(entries(outside)).resolves.toEqual([]);
    });

    test("a path that is not a note path, or under a dot folder, is a 400 and creates nothing", async () => {
      await put(".obsidian/app.json", "{}");
      const before = await entries();

      for (const bad of ["../outside/New.md", ".obsidian/New.md", "Prep/New.txt", "/abs.md", "New.md "]) {
        await expect(createNote(bad)).rejects.toMatchObject({ statusCode: 400 });
      }
      await expect(entries()).resolves.toEqual(before);
      await expect(entries(outside)).resolves.toEqual([]);
    });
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
        { type: "image/png", bytes: oversized, status: 413 },
      ];

      for (const { type, bytes, status } of cases) {
        await expect(createNoteAsset("Prep/Finals.md", type, bytes)).rejects.toMatchObject({ statusCode: status });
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
  });
});
