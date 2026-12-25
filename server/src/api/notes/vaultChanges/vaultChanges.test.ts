import fs, { chmod, mkdir, mkdtemp, rename, rm, symlink, unlink, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { NoteChangesDTO } from "shared/DTO/notes/types.js";
import { MAX_KEPT_CHANGES, MAX_LOOK_GAP_MS, MIN_LOOK_GAP_MS, checkVault } from "./vaultChanges.js";

const canDenyReads = typeof process.getuid === "function" && process.getuid() !== 0;

describe("noticing changes in the vault", () => {
  let base: string;
  let vault: string;
  let savedVaultDir: string | undefined;
  let clock: number;
  let moving: () => boolean;

  const put = async (rel: string, content = "x"): Promise<string> => {
    const abs = path.join(vault, ...rel.split("/"));
    await mkdir(path.dirname(abs), { recursive: true });
    await writeFile(abs, content);
    return abs;
  };

  /** A call after the time between full looks has passed, unless `wait` says otherwise. */
  const check = (cursor?: string, open: string[] = [], wait = MIN_LOOK_GAP_MS + 1): Promise<NoteChangesDTO> => {
    clock += wait;
    return checkVault({ cursor, open }, { now: () => clock, isMoving: () => moving() });
  };

  /** A first call, so that later ones are answered from a cursor. */
  const start = async (): Promise<string> => (await check()).cursor;

  beforeEach(async () => {
    savedVaultDir = process.env.NOTES_VAULT_DIR;
    base = await mkdtemp(path.join(os.tmpdir(), "vault-changes-"));
    vault = path.join(base, "vault");
    await mkdir(vault);
    process.env.NOTES_VAULT_DIR = vault;
    clock = 1_000_000;
    moving = () => false;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    if (savedVaultDir === undefined) delete process.env.NOTES_VAULT_DIR;
    else process.env.NOTES_VAULT_DIR = savedVaultDir;
    await chmod(path.join(vault, "locked"), 0o755).catch(() => {});
    await rm(base, { recursive: true, force: true });
  });

  test("a first call has no cursor to answer, gives one, and nothing is reported after it", async () => {
    await put("a.md");
    const first = await check();
    expect(first).toMatchObject({ rescan: true, changed: [], added: [], removed: [] });
    expect(await check(first.cursor)).toMatchObject({ rescan: false, changed: [], added: [], removed: [] });
  });

  test("a note edited in place is changed, even when size and modification time stay the same", async () => {
    const abs = await put("a.md", "aaaa");
    // Whole seconds, so that the time restored below is exactly the one that was there.
    const sealed = new Date("2024-01-01T00:00:00Z");
    await utimes(abs, sealed, sealed);
    const cursor = await start();
    await writeFile(abs, "bbbb");
    await utimes(abs, sealed, sealed);
    expect(await check(cursor)).toMatchObject({ changed: ["a.md"], added: [], removed: [] });
  });

  test("a note replaced by a rename, as Obsidian and this app save, is changed", async () => {
    const abs = await put("a.md", "aaaa");
    const cursor = await start();
    await writeFile(`${abs}.tmp`, "aaaa");
    await rename(`${abs}.tmp`, abs);
    expect(await check(cursor)).toMatchObject({ changed: ["a.md"], added: [], removed: [] });
  });

  test("made and removed files are named, once, by what is true now", async () => {
    await put("gone.md");
    await put("again.md", "one");
    await put("brief.md");
    const cursor = await start();
    await put("new.md");
    await unlink(path.join(vault, "gone.md"));
    await unlink(path.join(vault, "again.md"));
    await put("again.md", "two");
    await put("temp.md");
    await unlink(path.join(vault, "temp.md"));
    expect(await check(cursor)).toMatchObject({ added: ["new.md"], removed: ["gone.md"], changed: ["again.md"] });
  });

  test("a renamed folder is one removed and one added folder, with the files in it", async () => {
    await put("Old/a.md");
    const cursor = await start();
    await rename(path.join(vault, "Old"), path.join(vault, "New"));
    const answer = await check(cursor);
    expect(answer.removed).toEqual(["Old", "Old/a.md"]);
    expect(answer.added).toEqual(["New", "New/a.md"]);
    expect(answer.changed).toEqual([]);
  });

  test("a rename that only changes the case is a removal and an addition", async () => {
    await put("Note.md");
    const cursor = await start();
    await rename(path.join(vault, "Note.md"), path.join(vault, "note.md"));
    const answer = await check(cursor);
    expect(answer).toMatchObject({ removed: ["Note.md"], added: ["note.md"], changed: [] });
  });

  test("only what the note list shows counts: no dot names, other files or links to folders", async () => {
    const cursor = await (async () => {
      await put("shown.md");
      return start();
    })();
    await put(".hidden.md");
    await put(".obsidian/app.md");
    await put("readme.txt");
    await put("pic.png");
    await mkdir(path.join(base, "elsewhere"));
    await symlink(path.join(base, "elsewhere"), path.join(vault, "linked"));
    await put("target.md", "t");
    await symlink(path.join(vault, "target.md"), path.join(vault, "link.md"));
    await symlink(path.join(vault, ".obsidian", "app.md"), path.join(vault, "to-hidden.md"));
    const answer = await check(cursor);
    expect(answer.added).toEqual(["link.md", "pic.png", "target.md"]);
  });

  test("a linked note changes with its target", async () => {
    const target = await put("target.md", "aaaa");
    await symlink(target, path.join(vault, "link.md"));
    const cursor = await start();
    await writeFile(target, "bbbbbb");
    expect(await check(cursor)).toMatchObject({ changed: ["link.md", "target.md"] });
  });

  test.skipIf(!canDenyReads)("a folder that cannot be read keeps what was known about it", async () => {
    await put("locked/a.md");
    await put("open.md");
    const cursor = await start();
    await chmod(path.join(vault, "locked"), 0o000);
    expect(await check(cursor)).toMatchObject({ removed: [], added: [], changed: [], rescan: false });
    await chmod(path.join(vault, "locked"), 0o755);
    await put("locked/b.md");
    expect(await check(cursor)).toMatchObject({ added: ["locked/b.md"], removed: [] });
  });

  test("a vault that cannot be listed is an error, and only the real differences follow when it is back", async () => {
    await put("a.md");
    await put("b.md");
    const cursor = await start();
    const away = path.join(base, "away");
    await rename(vault, away);
    await expect(check(cursor)).rejects.toMatchObject({ statusCode: 503 });
    await rename(away, vault);
    await put("c.md");
    expect(await check(cursor)).toMatchObject({ added: ["c.md"], removed: [], changed: [] });
  });

  test("an open note is looked at on every call, the rest of the vault only when a look is due", async () => {
    const abs = await put("open.md", "aaaa");
    await put("other.md", "aaaa");
    const cursor = await start();
    await writeFile(abs, "bbbbbb");
    await writeFile(path.join(vault, "other.md"), "bbbbbb");
    await put("fresh.md");
    const soon = await check(cursor, ["open.md"], 10);
    expect(soon).toMatchObject({ changed: ["open.md"], added: [] });
    const later = await check(cursor, [], MIN_LOOK_GAP_MS);
    expect(later).toMatchObject({ changed: ["open.md", "other.md"], added: ["fresh.md"] });
  });

  test("an open note that was removed is named without a full look", async () => {
    await put("old.md");
    const cursor = await start();
    await unlink(path.join(vault, "old.md"));
    expect(await check(cursor, ["old.md", "../x.md", 5 as unknown as string], 10)).toMatchObject({
      removed: ["old.md"],
      added: [],
    });
  });

  test("an open note that is deleted and written again at once is changed, not removed", async () => {
    const abs = await put("a.md");
    const cursor = await start();
    await unlink(abs);
    const answer = check(cursor, ["a.md"], 0);
    setTimeout(() => void writeFile(abs, "new text"), 40);
    expect(await answer).toMatchObject({ changed: ["a.md"], removed: [] });
  });

  test("open notes of a vault that went away are not removed", async () => {
    await put("a.md");
    const cursor = await start();
    const answer = check(cursor, ["a.md"], 0);
    // Away after the vault was found, before the note is looked at.
    vi.spyOn(fs, "lstat").mockImplementationOnce((async (...args: Parameters<typeof fs.lstat>) => {
      await rename(vault, `${vault}-away`);
      return fs.lstat(...args);
    }) as typeof fs.lstat);
    await expect(answer).rejects.toMatchObject({ statusCode: 503 });
    await rename(`${vault}-away`, vault);
    expect(await check(cursor, ["a.md"])).toMatchObject({ rescan: false, changed: [], added: [], removed: [] });
  });

  test("an open path that the vault's list does not have is never added", async () => {
    // Stands for the old spelling of a renamed note on a Windows drive: not listed, but it answers `stat`.
    await put("real/a.md");
    await symlink(path.join(vault, "real"), path.join(vault, "link"));
    const cursor = await start();
    expect(await check(cursor, ["link/a.md"])).toMatchObject({ added: [], changed: [], removed: [] });
  });

  test("an open note that is away because a move has just started is not removed", async () => {
    await put("a.md");
    const cursor = await start();
    await unlink(path.join(vault, "a.md"));
    let asked = 0;
    moving = () => ++asked > 2; // Not yet moving when the check begins, moving when it ends.
    expect(await check(cursor, ["a.md"], 10)).toMatchObject({ removed: [] });
  });

  test("a folder that stays unreadable does not make the full looks more frequent", async (ctx) => {
    if (!canDenyReads) ctx.skip();
    await put("locked/a.md");
    moving = () => {
      clock += 4000;
      return false;
    };
    await chmod(path.join(vault, "locked"), 0o000);
    const cursor = await start();
    await put("b.md");
    expect(await check(cursor, [], 60_000)).toMatchObject({ added: [] });
  });

  test("a full look is not repeated before ten times as long as the last one took", async () => {
    await put("a.md");
    // Each look of the folder passes 4 s on the clock, so the look takes about 8 s.
    moving = () => {
      clock += 4000;
      return false;
    };
    const cursor = await start();
    await put("b.md");
    expect(await check(cursor, [], 60_000)).toMatchObject({ added: [] });
    expect(await check(cursor, [], 70_000)).toMatchObject({ added: ["b.md"] });
  });

  test("a look the computer slept through does not put the next one off for days", async () => {
    await put("a.md");
    const cursor = await start();
    // Eight hours pass while the folder is listed.
    const listed = vi.spyOn(fs, "readdir").mockImplementationOnce(((...args: Parameters<typeof fs.readdir>) => {
      clock += 8 * 3_600_000;
      return fs.readdir(...args);
    }) as typeof fs.readdir);
    await check(cursor);
    expect(listed).toHaveBeenCalled();
    await put("b.md");
    expect(await check(cursor, [], MAX_LOOK_GAP_MS + 1)).toMatchObject({ added: ["b.md"] });
  });

  test("calls that arrive during a look share it", async () => {
    await put("a.md");
    await put("sub/b.md");
    const readdir = vi.spyOn(fs, "readdir");
    const [one, two] = await Promise.all([check(), check()]);
    expect(one.cursor).toBe(two.cursor);
    // The root and the one folder, once.
    expect(readdir).toHaveBeenCalledTimes(2);
  });

  test("while files are being moved nothing is looked at and what is known is answered", async () => {
    await put("a.md");
    const cursor = await start();
    await put("b.md");
    moving = () => true;
    expect(await check(cursor)).toMatchObject({ added: [], rescan: false, cursor });
    moving = () => false;
    expect(await check(cursor)).toMatchObject({ added: ["b.md"] });
  });

  test("a move that starts in the middle of a look throws that look away", async () => {
    await put("a/one.md");
    await put("b/two.md");
    const cursor = await start();
    await rename(path.join(vault, "a"), path.join(vault, "c"));
    let calls = 0;
    moving = () => ++calls > 1;
    expect(await check(cursor)).toMatchObject({ added: [], removed: [], rescan: false });
    moving = () => false;
    expect(await check(cursor, [], 0)).toMatchObject({ added: ["c", "c/one.md"], removed: ["a", "a/one.md"] });
  });

  test("a vault that is moving before it was ever looked at answers a rescan, and the cursor is refused later", async () => {
    await put("a.md");
    moving = () => true;
    const early = await check();
    expect(early.rescan).toBe(true);
    moving = () => false;
    const answer = await check(early.cursor);
    expect(answer.rescan).toBe(true);
    expect(await check(answer.cursor)).toMatchObject({ rescan: false });
  });

  test("a cursor that is missing, malformed, from another process or another vault is a rescan", async () => {
    await put("a.md");
    const { cursor } = await check();
    const [, vaultId, seq] = cursor.split(":");
    for (const bad of [undefined, "", "nonsense", `${cursor}:1`, `deadbeef:${vaultId}:${seq}`, `${cursor.split(":")[0]}:other:${seq}`,
      `${cursor.split(":")[0]}:${vaultId}:-1`, `${cursor.split(":")[0]}:${vaultId}:99999`]) {
      const answer = await check(bad);
      expect(answer).toMatchObject({ rescan: true, changed: [], added: [], removed: [] });
      expect(answer.cursor).toBe(cursor);
    }
    expect(await check(cursor)).toMatchObject({ rescan: false });
  });

  test("another vault starts afresh and refuses the cursor of the first", async () => {
    await put("a.md");
    const first = await check();
    const second = path.join(base, "second");
    await mkdir(second);
    process.env.NOTES_VAULT_DIR = second;
    const answer = await check(first.cursor);
    expect(answer.rescan).toBe(true);
    expect(answer.vaultId).not.toBe(first.vaultId);
  });

  test("a cursor of this vault from before another one was looked at is refused", async () => {
    await put("a.md");
    const cursor = await start();
    const first = vault;
    process.env.NOTES_VAULT_DIR = path.join(base, "second");
    await mkdir(process.env.NOTES_VAULT_DIR);
    await start();
    process.env.NOTES_VAULT_DIR = first;
    await put("b.md");
    await start();
    expect(await check(cursor)).toMatchObject({ rescan: true });
  });

  test("more changes at once than are kept is a rescan, and a cursor that lost changes is too", async () => {
    const early = await start();
    for (let i = 0; i < 20; i++) await put(`seen/${i}.md`);
    const middle = (await check(early)).cursor;
    await Promise.all(Array.from({ length: MAX_KEPT_CHANGES + 100 }, (_, i) => put(`many/${i}.md`)));
    const flood = await check(middle);
    expect(flood).toMatchObject({ rescan: true, added: [] });
    expect(await check(flood.cursor)).toMatchObject({ rescan: false });
    expect(await check(early)).toMatchObject({ rescan: true });
  });

  test("older changes are dropped as a whole look, never half of one", async () => {
    const cursor = await start();
    await Promise.all(Array.from({ length: MAX_KEPT_CHANGES - 10 }, (_, i) => put(`a/${i}.md`)));
    const first = await check(cursor);
    await Promise.all(Array.from({ length: 20 }, (_, i) => put(`b/${i}.md`)));
    const second = await check(first.cursor);
    expect(second).toMatchObject({ rescan: false });
    expect(second.added).toHaveLength(21); // the folder and its 20 notes
    expect(await check(cursor)).toMatchObject({ rescan: true, added: [] });
  });
});
