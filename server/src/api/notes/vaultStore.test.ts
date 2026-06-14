import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { MAX_NOTE_BYTES } from "shared/domain/notes/vaultPath.js";
import { hashContent, listVault, readNote, resolveAsset } from "./vaultStore.js";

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

describe("vault store", () => {
  let base: string;
  let vault: string;
  let outside: string;
  let savedVaultDir: string | undefined;

  async function put(rel: string, content: string | Buffer = "", root = vault): Promise<string> {
    const abs = path.join(root, ...rel.split("/"));
    await mkdir(path.dirname(abs), { recursive: true });
    await writeFile(abs, content);
    return abs;
  }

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
    if (savedVaultDir === undefined) delete process.env.NOTES_VAULT_DIR;
    else process.env.NOTES_VAULT_DIR = savedVaultDir;
    await rm(base, { recursive: true, force: true });
  });

  test("with no vault configured the tree is empty and says it is not configured", async () => {
    delete process.env.NOTES_VAULT_DIR;
    await expect(listVault()).resolves.toEqual({ configured: false, notes: [], assets: [], truncated: false });

    process.env.NOTES_VAULT_DIR = "   ";
    await expect(listVault()).resolves.toEqual({ configured: false, notes: [], assets: [], truncated: false });
  });

  test("with a configured directory that does not exist, listing fails with a 503", async () => {
    process.env.NOTES_VAULT_DIR = path.join(base, "missing");
    await expect(listVault()).rejects.toMatchObject({ statusCode: 503 });
  });

  test("the tree lists notes and image attachments from nested folders as vault-relative paths, sorted regardless of case", async () => {
    await put("zeta.md");
    await put("Alpha.md");
    await put("Campaign.md");
    await put("campaign/Session 2.md");
    await put("campaign/session 1.md");
    await put("campaign/maps/Tavern.PNG");
    await put("Campaign.png");
    await put("banner.jpg");

    const tree = await listVault();

    expect(tree).toEqual({
      configured: true,
      notes: [
        { path: "Alpha.md" },
        { path: "Campaign.md" },
        { path: "campaign/session 1.md" },
        { path: "campaign/Session 2.md" },
        { path: "zeta.md" },
      ],
      assets: ["banner.jpg", "Campaign.png", "campaign/maps/Tavern.PNG"],
      truncated: false,
    });
  });

  test("folders and files whose names start with a dot, such as \".obsidian\", are not listed", async () => {
    let paths = {
      visibleNote: "visible.md",
      hiddenNote: ".obsidian/workspace.md",
      hiddenAsset: ".trash/map.png",
      hiddenStatus: 400,
    };
    const visibleNote = await put(paths.visibleNote, "Visible note");
    const hiddenNote = await put(paths.hiddenNote);
    const hiddenAsset = await put(paths.hiddenAsset);
    await put(".trash/old.md");
    await put("campaign/.draft.md");
    await put("campaign/.hidden.png");

    const expectedNotes = [{ path: "visible.md" }];
    if (!symlinksUnavailable) {
      paths = {
        visibleNote: "alias.md",
        hiddenNote: "workspace.md",
        hiddenAsset: "map.png",
        hiddenStatus: 404,
      };
      await symlink(visibleNote, path.join(vault, paths.visibleNote));
      await symlink(hiddenNote, path.join(vault, paths.hiddenNote));
      await symlink(hiddenAsset, path.join(vault, paths.hiddenAsset));
      expectedNotes.unshift({ path: paths.visibleNote });
    }

    await expect(readNote(paths.visibleNote)).resolves.toMatchObject({ content: "Visible note" });
    await expect(readNote(paths.hiddenNote)).rejects.toMatchObject({ statusCode: paths.hiddenStatus });
    await expect(resolveAsset(paths.hiddenAsset)).rejects.toMatchObject({ statusCode: paths.hiddenStatus });

    const tree = await listVault();

    expect(tree.notes).toEqual(expectedNotes);
    expect(tree.assets).toEqual([]);
  });

  test("files that are neither notes nor allowed images are not listed", async () => {
    await put("note.md");
    await put("logo.svg");
    await put("rules.pdf");
    await put("canvas.canvas");
    await put("README");
    await put("photo.webp");
    const deepFolder = Array.from({ length: 6 }, () => "chapter".repeat(25)).join("/");
    await put(`${deepFolder}/session.md`);
    await put(`${deepFolder}/map.png`);

    const tree = await listVault();

    expect(tree.notes).toEqual([{ path: "note.md" }]);
    expect(tree.assets).toEqual(["photo.webp"]);
  });

  test("the tree is cut at the note limit and reports that it was truncated", async () => {
    await put("a.md");
    await put("b.md");

    const atLimit = await listVault(2);
    expect(atLimit.notes).toHaveLength(2);
    expect(atLimit.truncated).toBe(false);

    await put("c.md");
    const overLimit = await listVault(2);
    expect(overLimit.notes).toHaveLength(2);
    expect(overLimit.truncated).toBe(true);
  });

  test("reading a note returns its text byte-exact, including a BOM and CRLF line endings", async () => {
    const text = "﻿# Session 3\r\nThe party arrives.\r\n";
    await put("campaign/Session 3.md", Buffer.from(text, "utf8"));

    const note = await readNote("campaign/Session 3.md");

    expect(note.path).toBe("campaign/Session 3.md");
    expect(note.content).toBe(text);
  });

  test("the hash is the same for unchanged content and changes when one byte changes", async () => {
    // A BOM, a Windows-1252 "é" (not valid UTF-8) and CRLF: hashing decoded text would lose the byte.
    await put("cafe.md", Buffer.from([0xef, 0xbb, 0xbf, 0x63, 0x61, 0x66, 0xe9, 0x0d, 0x0a]));

    const first = await readNote("cafe.md");
    const again = await readNote("cafe.md");
    expect(first.hash).toBe("b7495b50105f5955d8e15fade5151f60e5daa4846d0e354895329dd17658663b");
    expect(again.hash).toBe(first.hash);

    await put("cafe.md", Buffer.from([0xef, 0xbb, 0xbf, 0x63, 0x61, 0x66, 0xe8, 0x0d, 0x0a]));
    const changed = await readNote("cafe.md");
    expect(changed.hash).toBe("1f83379d27f7fadeea5094eed0d2b09749c698a2ec59e8d2ed80a895f0bea0b7");
    expect(hashContent(Buffer.from([0xef, 0xbb, 0xbf, 0x63, 0x61, 0x66, 0xe8, 0x0d, 0x0a]))).toBe(changed.hash);
  });

  test("a path with \"..\" or an absolute path is refused as a bad request", async () => {
    const inVault = await put("campaign/note.md");
    await put("secret.md", "outside", outside);

    for (const bad of ["../outside/secret.md", "campaign/../../outside/secret.md", inVault, "/etc/passwd.md"]) {
      await expect(readNote(bad)).rejects.toMatchObject({ statusCode: 400 });
    }
    await expect(resolveAsset("../outside/map.png")).rejects.toMatchObject({ statusCode: 400 });
  });

  test.skipIf(symlinksUnavailable)("a note that is a symlink to a file outside the vault is reported as not found", async () => {
    const secret = await put("secret.md", "outside the vault", outside);
    await symlink(secret, path.join(vault, "leak.md"));

    await expect(readNote("leak.md")).rejects.toMatchObject({ statusCode: 404 });
    await expect(listVault()).resolves.toMatchObject({ notes: [], assets: [] });
  });

  test.skipIf(symlinksUnavailable)("a note inside a symlinked folder that points outside the vault is reported as not found", async () => {
    await put("plans/secret.md", "outside the vault", outside);
    await symlink(path.join(outside, "plans"), path.join(vault, "linked"));

    await expect(readNote("linked/secret.md")).rejects.toMatchObject({ statusCode: 404 });
    await expect(listVault()).resolves.toMatchObject({ notes: [], assets: [] });
  });

  test("a note over 1 MB is refused with a 413", async () => {
    await put("limit.md", Buffer.alloc(MAX_NOTE_BYTES, 0x61));
    await put("huge.md", Buffer.alloc(MAX_NOTE_BYTES + 1, 0x61));

    await expect(readNote("limit.md")).resolves.toMatchObject({ path: "limit.md" });
    await expect(readNote("huge.md")).rejects.toMatchObject({ statusCode: 413 });
  });

  test("resolving an image asset returns its absolute path and an image content type; an svg or a note path is refused", async () => {
    const map = await put("campaign/maps/Tavern.PNG", Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    await put("logo.svg", "<svg/>");
    await put("campaign/note.md");

    await expect(resolveAsset("campaign/maps/Tavern.PNG")).resolves.toEqual({
      absolutePath: await realpath(map),
      contentType: "image/png",
    });
    await expect(resolveAsset("logo.svg")).rejects.toMatchObject({ statusCode: 400 });
    await expect(resolveAsset("campaign/note.md")).rejects.toMatchObject({ statusCode: 400 });
  });
});
