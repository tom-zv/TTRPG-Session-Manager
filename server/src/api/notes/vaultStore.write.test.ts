import { createHash } from "node:crypto";
import fs, { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { MAX_NOTE_BYTES } from "shared/domain/notes/vaultPath.js";
import { readNote, writeNote } from "./vaultStore.js";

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

describe("vault store writes", () => {
  let base: string;
  let vault: string;
  let outside: string;
  let savedVaultDir: string | undefined;

  async function put(rel: string, content: string, root = vault): Promise<string> {
    const abs = path.join(root, ...rel.split("/"));
    await mkdir(path.dirname(abs), { recursive: true });
    await writeFile(abs, content);
    return abs;
  }

  const entries = async () => (await readdir(vault, { recursive: true })).sort();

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
});
