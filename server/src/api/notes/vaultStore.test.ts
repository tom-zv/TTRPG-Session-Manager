import fs, { chmod, mkdir, mkdtemp, realpath, rm, symlink, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { MAX_NOTE_BYTES, MAX_TREE_NOTES } from "shared/domain/notes/vaultPath.js";
import { hashContent, listVault, readNote, resolveAsset, searchNotes } from "./vaultStore.js";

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
const canDenyReads = typeof process.getuid === "function" && process.getuid() !== 0;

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
    vi.restoreAllMocks();
    if (savedVaultDir === undefined) delete process.env.NOTES_VAULT_DIR;
    else process.env.NOTES_VAULT_DIR = savedVaultDir;
    await rm(base, { recursive: true, force: true });
  });

  test("with no vault configured the tree is empty and says it is not configured", async () => {
    delete process.env.NOTES_VAULT_DIR;
    await expect(listVault()).resolves.toEqual({ configured: false, vaultId: null, notes: [], folders: [], assets: [], pdfs: [], truncated: false });

    process.env.NOTES_VAULT_DIR = "   ";
    await expect(listVault()).resolves.toEqual({ configured: false, vaultId: null, notes: [], folders: [], assets: [], pdfs: [], truncated: false });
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
      vaultId: expect.stringMatching(/^[a-f0-9]{64}$/),
      notes: [
        { path: "Alpha.md" },
        { path: "Campaign.md" },
        { path: "campaign/session 1.md" },
        { path: "campaign/Session 2.md" },
        { path: "zeta.md" },
      ],
      folders: ["campaign", "campaign/maps"],
      assets: ["banner.jpg", "Campaign.png", "campaign/maps/Tavern.PNG"],
      pdfs: [],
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

  test("files that are neither notes, allowed images nor PDFs are not listed, and PDFs have a list of their own", async () => {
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
    expect(tree.pdfs).toEqual(["rules.pdf"]);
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

    // The cut follows the tree's order, however long a nested folder takes to read.
    await put("Acts/one/two/three/deep.md");
    expect((await listVault(2)).notes).toEqual([{ path: "a.md" }, { path: "Acts/one/two/three/deep.md" }]);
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

  test.skipIf(symlinksUnavailable)("the vault id is the same when the vault is configured through a symlink to its root", async () => {
    const direct = await listVault();
    const alias = path.join(base, "alias");
    await symlink(vault, alias);
    process.env.NOTES_VAULT_DIR = `${alias}${path.sep}`;

    await expect(listVault()).resolves.toMatchObject({ vaultId: direct.vaultId });
  });

  test("the vault id is opaque and stays the same for the same root across module reloads, and differs for another root", async () => {
    const first = await listVault();
    expect(first.vaultId).toMatch(/^[a-f0-9]{64}$/);
    expect(first.vaultId).not.toContain(path.basename(base));

    // A restart loads the store afresh; the id depends only on the vault's canonical root.
    vi.resetModules();
    const reloaded = await import("./vaultStore.js");
    await expect(reloaded.listVault()).resolves.toMatchObject({ vaultId: first.vaultId });

    const other = path.join(base, "other");
    await mkdir(other);
    process.env.NOTES_VAULT_DIR = other;
    const otherTree = await listVault();
    expect(otherTree.vaultId).toMatch(/^[a-f0-9]{64}$/);
    expect(otherTree.vaultId).not.toBe(first.vaultId);
  });

  describe("search", () => {
    test("finds titles and text case-insensitively, one hit per note, title matches first, each group in path order", async () => {
      await put("Prep/Referee Notes.md", "# Referee\nThe referee calls time.\n");
      await put("b/Session.md", "Intro\r\nsecond\rThe REFEREE  whistles\tloudly.\nreferee again\n");
      await put("a/Recap.md", "\uFEFFthe referee is late\n");
      await put("referee.md", "\uFEFF\n");
      await put("Other.md", "No match here.\n");

      const result = await searchNotes("  Referee ");

      expect(result).toEqual({
        hits: [
          { path: "Prep/Referee Notes.md", line: 1, excerpt: "# Referee" },
          { path: "referee.md", line: 1, excerpt: "referee" },
          { path: "a/Recap.md", line: 1, excerpt: "the referee is late" },
          { path: "b/Session.md", line: 3, excerpt: "The REFEREE whistles loudly." },
        ],
        truncated: false,
        skipped: 0,
      });
    });

    test("hidden notes and notes behind a symlink out of the vault are not searched", async () => {
      await put("visible.md", "secret phrase\n");
      await put(".obsidian/copy.md", "secret phrase\n");
      await put("campaign/.draft.md", "secret phrase\n");
      if (!symlinksUnavailable) {
        const outsideNote = await put("leak.md", "secret phrase\n", outside);
        await symlink(outsideNote, path.join(vault, "leak.md"));
        await symlink(outside, path.join(vault, "linked"));
      }

      const result = await searchNotes("secret phrase");

      expect(result.hits.map(hit => hit.path)).toEqual(["visible.md"]);
      expect(result.skipped).toBe(0);
    });

    test("an excerpt is a short window around the match in a long line", async () => {
      const line = `${"lead ".repeat(200)}the hidden door${" tail".repeat(200)}`;
      await put("long.md", `intro\n${line}\n`);

      const [hit] = (await searchNotes("hidden door")).hits;

      expect(hit.line).toBe(2);
      expect(hit.excerpt).toContain("the hidden door");
      expect(hit.excerpt.startsWith("…")).toBe(true);
      expect(hit.excerpt.endsWith("…")).toBe(true);
      expect(hit.excerpt.length).toBeLessThanOrEqual(142);
    });

    test("a match after characters that lowercase to more than one character is still in the excerpt", async () => {
      // "İ" lowercases to two code units, so indexes in the lowered line run ahead of the source.
      await put("dotted.md", `${"İ".repeat(100)} the Referee waits ${"x".repeat(300)}\n`);

      const [hit] = (await searchNotes("referee")).hits;

      expect(hit.line).toBe(1);
      expect(hit.excerpt).toContain("the Referee waits");
    });

    test.skipIf(!canDenyReads)("a folder that cannot be read is left out, readable matches are kept and the result says it was cut", async () => {
      await put("Readable/found.md", "the dragon sleeps\n");
      await put("Locked/hidden dragon.md", "dragon\n");
      const locked = path.join(vault, "Locked");
      await chmod(locked, 0o000);
      try {
        const result = await searchNotes("dragon");

        expect(result).toEqual({
          hits: [{ path: "Readable/found.md", line: 1, excerpt: "the dragon sleeps" }],
          truncated: true,
          skipped: 0,
        });
      } finally {
        await chmod(locked, 0o755);
      }
    });

    test("a folder that vanishes while the vault is listed is left out and the result says it was cut", async () => {
      await put("Readable/found.md", "the dragon sleeps\n");
      await put("Gone/dragon.md", "dragon\n");
      const gone = path.join(vault, "Gone");
      const readdirOf = fs.readdir;
      vi.spyOn(fs, "readdir").mockImplementation((async (target: string, options: { withFileTypes: true }) => {
        if (String(target) === gone) await rm(gone, { recursive: true, force: true });
        return readdirOf(target, options);
      }) as typeof fs.readdir);

      const result = await searchNotes("dragon");

      expect(result).toEqual({
        hits: [{ path: "Readable/found.md", line: 1, excerpt: "the dragon sleeps" }],
        truncated: true,
        skipped: 0,
      });
    });

    test("oversized and vanished notes are skipped and counted instead of failing the search", async () => {
      await put("found.md", "the dragon sleeps\n");
      await put("dragon huge.md", Buffer.concat([Buffer.from("dragon\n"), Buffer.alloc(MAX_NOTE_BYTES, 0x61)]));
      const gone = await put("vanished dragon.md", "dragon\n");
      const realpathOf = fs.realpath;
      vi.spyOn(fs, "realpath").mockImplementation(async (target, options) => {
        if (String(target) === gone) await unlink(gone).catch(() => {});
        return realpathOf(target, options);
      });

      const result = await searchNotes("dragon");

      expect(result).toEqual({
        hits: [{ path: "found.md", line: 1, excerpt: "the dragon sleeps" }],
        truncated: false,
        skipped: 2,
      });
    });

    test("at most 50 hits are returned and the result says it was cut", async () => {
      for (let i = 0; i < 51; i++) await put(`n${String(i).padStart(2, "0")}.md`, "goblin\n");

      const result = await searchNotes("goblin");

      expect(result.hits).toHaveLength(50);
      expect(result.hits[49].path).toBe("n49.md");
      expect(result.truncated).toBe(true);
    });

    test("a search over a tree that was cut at the note limit says it was cut", async () => {
      await Promise.all(Array.from({ length: MAX_TREE_NOTES + 1 }, (_, i) => writeFile(path.join(vault, `n${i}.md`), "")));
      await put("zz.md", "kobold\n");

      const result = await searchNotes("kobold");

      expect(result.truncated).toBe(true);
    });

    test("no more than a few notes are read at the same time", async () => {
      for (let i = 0; i < 40; i++) await put(`n${i}.md`, "owlbear\n");
      const readFile = fs.readFile;
      let open = 0;
      let peak = 0;
      vi.spyOn(fs, "readFile").mockImplementation(async (...args: Parameters<typeof fs.readFile>) => {
        open++;
        peak = Math.max(peak, open);
        try {
          await new Promise(resolve => setImmediate(resolve));
          return await readFile(...args);
        } finally {
          open--;
        }
      });

      const result = await searchNotes("owlbear");

      expect(result.hits).toHaveLength(40);
      expect(peak).toBeGreaterThan(1);
      expect(peak).toBeLessThanOrEqual(12);
    });

    test("a query shorter than 2 or longer than 200 characters after trimming is a 400", async () => {
      for (const bad of ["", "   ", " a ", "x".repeat(201)]) {
        await expect(searchNotes(bad)).rejects.toMatchObject({ statusCode: 400 });
      }
      await expect(searchNotes(` ${"x".repeat(200)} `)).resolves.toMatchObject({ hits: [] });
    });

    test("with no vault configured, or a missing one, search fails with 503", async () => {
      delete process.env.NOTES_VAULT_DIR;
      await expect(searchNotes("anything")).rejects.toMatchObject({ statusCode: 503 });
      process.env.NOTES_VAULT_DIR = path.join(base, "missing");
      await expect(searchNotes("anything")).rejects.toMatchObject({ statusCode: 503 });
    });
  });
});
