import fs from "node:fs/promises";
import path from "node:path";
import type { RowDataPacket } from "mysql2";
import { describe, expect, test, vi } from "vitest";
import folderModel from "../../../src/api/audio/folders/folderModel.js";
import fileModel from "../../../src/api/audio/files/fileModel.js";
import { FOLDERS } from "../../../src/api/audio/folders/constants.js";
import folderService from "../../../src/api/audio/folders/folderService.js";
import libraryLockModel, { withLibraryLock } from "../../../src/api/audio/libraryLockModel.js";
import { resolvePublicDir, rootDir } from "../../../src/config/server-config.js";
import { audioPool } from "../../../src/db.js";
import { downloadDirectUrl } from "../../../src/services/fileDownload/downloadFunctions.js";
import { asToken } from "../../support/http.js";
import { fileRows, folderId, libraryPath, session, useTempLibrary, wav, writeAudio } from "../../support/audioLibrary.js";

const realLibrary = useTempLibrary();

async function moveAudio(from: string, to: string) {
  await fs.mkdir(path.dirname(libraryPath(to)), { recursive: true });
  await fs.rename(libraryPath(from), libraryPath(to));
}

/** Every row a scan could remove or change, with ids, settings, memberships and order. */
async function libraryRows() {
  const rows: Record<string, RowDataPacket[]> = {};
  for (const [table, order] of [
    ["folders", "id"], ["files", "id"], ["collections", "id"], ["collection_files", "collection_id, position"],
    ["collection_sfx_macros", "collection_id, position"], ["sfx_macros", "id"], ["sfx_macro_files", "macro_id, file_id"],
  ]) {
    [rows[table]] = await audioPool.query<RowDataPacket[]>(`SELECT * FROM ${table} ORDER BY ${order}`);
  }
  return rows;
}

describe("scanning keeps the identity of moved files", () => {
  test("a file moved on disk keeps its id, name and playlist membership, also into a new folder", async () => {
    const { scan, createPlaylist } = await session();
    await writeAudio("music/Battle/a.wav");
    await writeAudio("music/Battle/b.wav", wav(3));
    expect(await scan()).toMatchObject({ filesAdded: 2, filesMoved: 0, foldersAdded: 1 });
    const [a, b] = await fileRows();
    expect(a).toMatchObject({ name: "a", rel_path: "audio/music/Battle/a.wav", duration: 2 });
    const members = await createPlaylist([a.id, b.id]);

    // The target folder `Camp` gets its row in the same scan that pairs the file.
    await moveAudio("music/Battle/a.wav", "music/Camp/a.wav");
    expect(await scan()).toEqual({
      filesAdded: 0, filesDeleted: 0, deletedFileIds: [], filesMoved: 1, foldersAdded: 1, foldersDeleted: 0, skipped: [],
      movedExamples: [{ name: "a", from: "audio/music/Battle/a.wav", to: "audio/music/Camp/a.wav" }],
    });

    expect(await fileRows()).toEqual([
      { ...b },
      { ...a, rel_path: "audio/music/Camp/a.wav", folder_id: await folderId("Camp") },
    ]);
    expect(await members()).toEqual([{ id: a.id, position: 0 }, { id: b.id, position: 1 }]);
  });

  test("a scan closes a shared gap in a playlist and mixed board only when the entire scan commits", async () => {
    const { agent, token, scan, createPlaylist } = await session();
    await writeAudio("music/Old/gone.wav");
    await writeAudio("music/Old/moved.wav");
    await writeAudio("music/stays.wav");
    await scan();
    const [gone, moved, stays] = await fileRows();
    const playlist = await createPlaylist([stays.id, gone.id, moved.id]);
    await audioPool.execute("INSERT INTO collections (id, name, type) VALUES (42, 'Deck', 'sfx')");
    await audioPool.execute("INSERT INTO sfx_macros (id, name) VALUES (1, 'Roll')");
    await audioPool.execute("INSERT INTO collection_sfx_macros VALUES (42, 1, 2)");
    await audioPool.execute(
      "INSERT INTO collection_files (collection_id, file_id, position) VALUES (42, ?, 0), (42, ?, 1), (42, ?, 3)",
      [moved.id, gone.id, stays.id],
    );
    const before = await libraryRows();
    await moveAudio("music/Old/moved.wav", "music/New/moved.wav");
    await fs.rm(libraryPath("music/Old"), { recursive: true });
    await writeAudio("music/new.wav");

    // Fail after the file cascade and position writes, before the old folder can be removed.
    vi.spyOn(folderModel, "deleteFolders").mockRejectedValueOnce(new Error("folder write failed"));
    await asToken(agent.post("/api/audio/files/scan"), token).send({ removeMissingFileIds: [gone.id] }).expect(500);
    expect(await libraryRows()).toEqual(before);

    const result = await scan([gone.id]);
    expect(await playlist()).toEqual([{ id: stays.id, position: 0 }, { id: moved.id, position: 1 }]);
    const board = await asToken(agent.get("/api/audio/collections/sfx/42?includeFiles=true"), token).expect(200);
    expect(board.body.items).toMatchObject([
      { type: "audio", id: moved.id, position: 0, path: "audio/music/New/moved.wav" },
      { type: "macro", id: 1, position: 1 },
      { type: "audio", id: stays.id, position: 2 },
    ]);
    expect(result).toMatchObject({
      filesAdded: 1, filesMoved: 1, filesDeleted: 1, deletedFileIds: [gone.id], foldersDeleted: 1,
    });
  });

  test("ambiguous candidates and unknown durations are not paired", async () => {
    const { scan, createPlaylist } = await session();
    await writeAudio("music/Old/a.wav");
    // Unreadable audio: the row's duration stays unknown.
    await writeAudio("music/Old/c.wav", "not audio");
    await scan();
    const [a, c] = await fileRows();
    expect(c.duration).toBeNull();
    const members = await createPlaylist([a.id, c.id]);

    // a.wav moved, and another file with its name and duration appeared: either could be it.
    await moveAudio("music/Old/a.wav", "music/New/a.wav");
    await writeAudio("music/Other/a.wav");
    await moveAudio("music/Old/c.wav", "music/New/c.wav");
    expect(await scan()).toMatchObject({
      filesAdded: 3, filesDeleted: 0, filesMoved: 0,
      missing: { fileIds: expect.arrayContaining([a.id, c.id]), collections: 1 },
    });
    expect(await scan([a.id, c.id])).toMatchObject({ filesAdded: 0, filesDeleted: 2, filesMoved: 0 });

    const rows = await fileRows();
    expect(rows.map((row) => row.rel_path)).toEqual([
      "audio/music/New/a.wav", "audio/music/New/c.wav", "audio/music/Other/a.wav",
    ]);
    expect(rows.map((row) => row.id)).not.toContain(a.id);
    expect(rows.map((row) => row.id)).not.toContain(c.id);
    expect(await members()).toEqual([]);
  });

  test("two rows that store one path both stay unpaired when its file moves", async () => {
    const { scan, createPlaylist } = await session();
    await writeAudio("music/a.wav");
    await scan();
    // A library from before uq_files_rel_path: a second row for the same path, with its own
    // membership. The key refuses a real duplicate, so the file list reports it at that path.
    await audioPool.execute(
      "INSERT INTO files (name, audio_type, rel_path, folder_id, duration) VALUES ('a', 'music', ?, ?, 2)",
      ["audio/music/stale-a.wav", FOLDERS.MUSIC],
    );
    const [a, twin] = await fileRows();
    expect(twin.rel_path).toBe("audio/music/stale-a.wav");
    const members = await createPlaylist([a.id, twin.id]);
    const readRows = fileModel.getAllAudioFiles;
    vi.spyOn(fileModel, "getAllAudioFiles").mockImplementation(async () => (await readRows()).map(
      (row) => row.id === twin.id ? { ...row, rel_path: a.rel_path } : row,
    ));

    await moveAudio("music/a.wav", "music/Camp/a.wav");
    expect(await scan([a.id, twin.id])).toMatchObject({ filesAdded: 1, filesDeleted: 2, filesMoved: 0 });

    // Neither row inherits the file: picking one would hand it the other's memberships.
    const rows = await fileRows();
    expect(rows.map((row) => row.rel_path)).toEqual(["audio/music/Camp/a.wav"]);
    expect([a.id, twin.id]).not.toContain(rows[0].id);
    expect(await members()).toEqual([]);
  });

  test.skipIf(process.getuid?.() === 0)("a scan that cannot read a directory changes nothing", async () => {
    const { scan, agent, token, createPlaylist } = await session();
    await writeAudio("music/Battle/a.wav");
    await scan();
    const [a] = await fileRows();
    await createPlaylist([a.id]);
    const before = await libraryRows();

    // Without the abort, a.wav would be deleted as missing and `Locked` added.
    await fs.rm(libraryPath("music/Battle/a.wav"));
    await writeAudio("music/Locked/b.wav");
    await fs.chmod(libraryPath("music/Locked"), 0o000);
    try {
      const response = await asToken(agent.post("/api/audio/files/scan"), token);
      expect(response.status).toBeGreaterThanOrEqual(500);
      expect(response.text).not.toContain(path.dirname(libraryPath("")));
    } finally {
      await fs.chmod(libraryPath("music/Locked"), 0o755);
    }

    expect(await libraryRows()).toEqual(before);
  });

  test("a second scan started while one runs waits for it and finds nothing left to add", async () => {
    const { scan } = await session();
    for (const name of ["a", "b", "c", "d"]) await writeAudio(`music/Battle/${name}.wav`);
    const results = await Promise.all([scan(), scan()]);
    expect(results.map((result) => result.filesAdded).sort()).toEqual([0, 4]);
    expect(results.map((result) => result.foldersAdded).sort()).toEqual([0, 1]);
    expect(await fileRows()).toHaveLength(4);
  });
});

describe("a missing file in use", () => {
  test("keeps a pack’s tracks, scene, pads and macro layers until their folder comes back", async () => {
    const { agent, token, scan } = await session();
    const names = ["layer", "pad", "scene", "standalone", "track"];
    for (const name of names) await writeAudio(`music/Old/Deep/${name}.wav`);
    await scan();
    const [layer, pad, scene, standalone, track] = await fileRows();
    await audioPool.execute(
      "INSERT INTO collections (id, name, type) VALUES (1, 'Town', 'playlist'), (2, 'Rain', 'ambience'), (3, 'Deck', 'sfx')",
    );
    await audioPool.execute(
      `INSERT INTO collection_files (collection_id, file_id, position, volume, active) VALUES
       (1, ?, 0, 1, 0), (1, ?, 1, 0.25, 0), (2, ?, 0, 0.5, 1), (3, ?, 0, 1, 0)`,
      [pad.id, track.id, scene.id, pad.id],
    );
    await audioPool.execute("INSERT INTO sfx_macros (id, name) VALUES (1, 'Roll'), (2, 'Loose')");
    await audioPool.execute("INSERT INTO collection_sfx_macros VALUES (3, 1, 1)");
    await audioPool.execute(
      "INSERT INTO sfx_macro_files (macro_id, file_id, delay, volume) VALUES (1, ?, 250, 0.5), (2, ?, 0, 0)",
      [layer.id, standalone.id],
    );
    await asToken(agent.post("/api/audio/packs"), token)
      .send({ name: "Docks", collectionIds: { playlist: 1, ambience: 2, sfx: 3 } }).expect(201);
    const before = await libraryRows();
    const aside = path.join(path.dirname(libraryPath("")), "aside");
    await fs.rename(libraryPath("music/Old"), aside);
    const result = await scan();
    expect(result).toMatchObject({
      filesDeleted: 0, foldersDeleted: 0, deletedFileIds: [],
      missing: { collections: 3, macros: 2 },
    });
    expect(result.missing.fileIds.sort()).toEqual([layer.id, pad.id, scene.id, standalone.id, track.id].sort());
    expect(result.missing.examples).toHaveLength(3);
    for (const example of result.missing.examples) {
      expect(names).toContain(example.name);
      expect(example.path).toBe(`audio/music/Old/Deep/${example.name}.wav`);
    }
    expect(await libraryRows()).toEqual(before);

    await fs.rename(aside, libraryPath("music/Old"));
    expect(await scan()).not.toHaveProperty("missing");
    expect(await libraryRows()).toEqual(before);
    await agent.get(`/${track.rel_path}`).expect(200);

    // Only the macro references this sound directly. Its board still counts.
    await fs.rm(libraryPath("music/Old/Deep/layer.wav"));
    expect(await scan()).toMatchObject({ missing: { fileIds: [layer.id], collections: 1, macros: 1 } });
  });

  test("confirmation removes only listed files still missing, even if another file disappeared", async () => {
    const { agent, token, scan, createPlaylist } = await session();
    for (const name of ["a", "b", "c", "unused"]) await writeAudio(`music/${name}.wav`);
    await scan();
    const [a, b, c, unused] = await fileRows();
    const members = await createPlaylist([a.id, b.id, c.id]);
    for (const file of [a, b, unused]) await fs.rm(libraryPath(`music/${file.name}.wav`));
    const result = await scan();
    expect(result.deletedFileIds).toEqual([]);
    expect(result.missing.collections).toBe(1);
    expect(result.missing.fileIds.sort()).toEqual([a.id, b.id, unused.id].sort());
    await writeAudio("music/b.wav");
    await fs.rm(libraryPath("music/c.wav"));
    await asToken(agent.post("/api/audio/files/scan"), token).send({ removeMissingFileIds: [a.id, "oops"] }).expect(400);
    expect(await scan(result.missing.fileIds)).toMatchObject({
      deletedFileIds: [a.id, unused.id].sort((left, right) => left - right),
      missing: { fileIds: [c.id], collections: 1, examples: [{ name: c.name, path: c.rel_path }] },
    });
    expect(await members()).toEqual([{ id: b.id, position: 0 }, { id: c.id, position: 1 }]);
  });
});

describe("a missing built-in folder", () => {
  test.each([
    { name: "a populated folder", missing: "music", named: "audio/music" },
    { name: "the empty upload folder", missing: "upload", named: "audio/upload" },
    { name: "the whole library", missing: "", named: "audio" },
  ])("stops the scan and changes nothing: $name", async ({ missing, named }) => {
    const { agent, token, scan, createPlaylist } = await session();
    await writeAudio("music/Battle/a.wav");
    await writeAudio("music/b.wav", wav(3));
    await writeAudio("sfx/gone.wav");
    await scan();
    const [a, b, gone] = await fileRows();
    await createPlaylist([b.id, gone.id, a.id]);
    await audioPool.execute("UPDATE collection_files SET volume = 0.25 WHERE file_id = ?", [a.id]);
    await audioPool.execute("UPDATE files SET icon = 'GiDrum' WHERE id = ?", [b.id]);
    await audioPool.execute("INSERT INTO sfx_macros (id, name) VALUES (1, 'Charge')");
    await audioPool.execute(
      "INSERT INTO sfx_macro_files (macro_id, file_id, delay, volume) VALUES (1, ?, 250, 0.5)", [a.id],
    );
    const before = await libraryRows();

    // Changes elsewhere that a healthy scan would write: a removed file, a new folder and file.
    await fs.rm(libraryPath("sfx/gone.wav"));
    await writeAudio("ambience/Rain/new.wav");
    const aside = path.join(path.dirname(libraryPath("")), "aside");
    await fs.rename(libraryPath(missing), aside);

    const refused = await asToken(agent.post("/api/audio/files/scan"), token).expect(409);
    expect(refused.body.message).toContain(`"${named}"`);
    expect(refused.text).not.toContain(path.dirname(libraryPath("")));
    expect(await libraryRows()).toEqual(before);
    await expect(fs.access(libraryPath(missing))).rejects.toMatchObject({ code: "ENOENT" });

    await fs.rename(aside, libraryPath(missing));
    expect(await scan([gone.id])).toEqual({
      filesAdded: 1, filesDeleted: 1, deletedFileIds: [gone.id], filesMoved: 0, foldersAdded: 1, foldersDeleted: 0, skipped: [],
    });
    await asToken(agent.post("/api/audio/files/upload"), token)
      .attach("files", wav(1), { filename: "later.wav", contentType: "audio/wav" })
      .expect(201);

    const after = await libraryRows();
    expect(after.folders).toEqual([...before.folders, expect.objectContaining({ name: "Rain" })]);
    expect(after.files).toEqual([
      ...before.files.filter(({ id }) => id !== gone.id),
      expect.objectContaining({ rel_path: "audio/ambience/Rain/new.wav" }),
      expect.objectContaining({ rel_path: "audio/upload/later.wav", folder_id: FOLDERS.UPLOAD }),
    ]);
    expect(after.collection_files.map(({ file_id, volume }) => ({ file_id, volume }))).toEqual(
      before.collection_files.filter(({ file_id }) => file_id !== gone.id)
        .map(({ file_id, volume }) => ({ file_id, volume })),
    );
    expect(after.sfx_macro_files).toEqual(before.sfx_macro_files);
  });

  test("Scan keeps an unused missing file and its folders until the GM confirms removal", async () => {
    const { scan } = await session();
    const { folders } = await libraryRows();
    await writeAudio("music/Battle/Boss/a.wav");
    await scan();
    const before = await libraryRows();
    const [file] = await fileRows();
    await fs.rm(libraryPath("music/Battle"), { recursive: true });
    const result = await scan();
    expect(result).toMatchObject({
      filesDeleted: 0, deletedFileIds: [], foldersDeleted: 0,
      missing: { fileIds: [file.id], collections: 0, macros: 0, examples: [{ name: "a", path: file.rel_path }] },
    });
    expect(await libraryRows()).toEqual(before);
    expect(await scan(result.missing.fileIds)).toMatchObject({ filesDeleted: 1, deletedFileIds: [file.id] });
    expect(await libraryRows()).toMatchObject({ folders, files: [] });
  });
});

describe("a row owns its path until a scan pairs its moved file", () => {
  test("upload and rename do not reuse the path, and the rescan moves the original row", async () => {
    const { agent, token, scan, createPlaylist } = await session();
    await writeAudio("music/a.wav");
    await writeAudio("music/b.wav", wav(3));
    await scan();
    const [a, b] = await fileRows();
    const members = await createPlaylist([a.id]);

    // Moved on disk and not yet scanned: `music/a.wav` is vacant on disk, but row a owns it.
    await moveAudio("music/a.wav", "music/Camp/a.wav");
    await asToken(agent.post("/api/audio/files/upload"), token)
      .field("folder_id", String(FOLDERS.MUSIC))
      .attach("files", wav(4), { filename: "a.wav", contentType: "audio/wav" })
      .expect(201);
    await asToken(agent.put(`/api/audio/files/${b.id}`), token).send({ name: "a" }).expect(400);
    await expect(fs.access(libraryPath("music/a.wav"))).rejects.toMatchObject({ code: "ENOENT" });
    await fs.access(libraryPath("music/b.wav"));

    expect(await scan()).toMatchObject({ filesAdded: 0, filesDeleted: 0, filesMoved: 1 });
    const rows = await fileRows();
    expect(rows.map(({ id, rel_path }) => ({ id, rel_path }))).toEqual([
      { id: a.id, rel_path: "audio/music/Camp/a.wav" },
      { id: expect.any(Number), rel_path: "audio/music/a (1).wav" },
      { id: b.id, rel_path: "audio/music/b.wav" },
    ]);
    expect(await members()).toEqual([{ id: a.id, position: 0 }]);
  });
});

describe("a transfer into a folder renamed before it publishes", () => {
  async function battleFolder(scan: () => Promise<unknown>): Promise<number> {
    await fs.mkdir(libraryPath("music/Battle"));
    await scan();
    return (await folderId("Battle"))!;
  }

  /** Carry the staged file along with the directory just before the transfer publishes. */
  function renameBeforeNextPublish(id: number) {
    const withLock = libraryLockModel.withLibraryLock;
    vi.spyOn(libraryLockModel, "withLibraryLock").mockImplementationOnce(async (task, options) => {
      await folderService.updateFolder(id, { name: "Combat" });
      return withLock(task, options);
    });
  }

  test("an upload is refused with 409 and leaves no file or row", async () => {
    const { agent, token, scan } = await session();
    const battle = await battleFolder(scan);
    renameBeforeNextPublish(battle);
    await asToken(agent.post("/api/audio/files/upload"), token)
      .field("folder_id", String(battle))
      .attach("files", wav(1), { filename: "a.wav", contentType: "audio/wav" })
      .expect(409);
    expect(await fs.readdir(libraryPath("music/Combat"))).toEqual([]);
    await expect(fs.access(libraryPath("music/Battle"))).rejects.toMatchObject({ code: "ENOENT" });
    expect(await fileRows()).toEqual([]);
  });

  test("a download is refused and leaves no file or row", async () => {
    const { scan } = await session();
    const battle = await battleFolder(scan);
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(new Uint8Array(wav(1)), {
      headers: { "content-type": "audio/wav" },
    }));
    renameBeforeNextPublish(battle);
    await expect(downloadDirectUrl(
      { name: "Track", url: "https://example.com/track.wav", folder_id: battle },
      libraryPath("music/Battle"),
    )).rejects.toMatchObject({ statusCode: 409 });
    expect(await fs.readdir(libraryPath("music/Combat"))).toEqual([]);
    await expect(fs.access(libraryPath("music/Battle"))).rejects.toMatchObject({ code: "ENOENT" });
    expect(await fileRows()).toEqual([]);
  });
});

/** Make removing a staged upload (`.upload-<uuid>.part`) fail with EIO; other removals still run. */
function failStagedRemoval() {
  const rm = fs.rm;
  const attempts: string[] = [];
  vi.spyOn(fs, "rm").mockImplementation(async (target, options) => {
    if (/^\.upload-.*\.part$/.test(path.basename(String(target)))) {
      attempts.push(String(target));
      throw Object.assign(new Error("EIO: i/o error, rm"), { code: "EIO" });
    }
    return rm(target, options);
  });
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  return { attempts, logged };
}

describe("a staged upload that cannot be removed", () => {
  test("a committed upload still answers 201 with one row, and the cleanup error is logged", async () => {
    const { agent, token } = await session();
    const { attempts, logged } = failStagedRemoval();
    await asToken(agent.post("/api/audio/files/upload"), token)
      .field("folder_id", String(FOLDERS.MUSIC))
      .attach("files", wav(1), { filename: "a.wav", contentType: "audio/wav" })
      .attach("files", wav(2), { filename: "b.wav", contentType: "audio/wav" })
      .expect(201);

    // Both staged files were attempted before the answer, not just the first to fail.
    expect(attempts).toHaveLength(2);
    expect(logged).toHaveBeenCalledTimes(2);
    expect((await fileRows()).map(({ rel_path }) => rel_path)).toEqual(["audio/music/a.wav", "audio/music/b.wav"]);
  });

  test("an original failure stays the reported error", async () => {
    const { agent, token, scan } = await session();
    await fs.mkdir(libraryPath("music/Battle"));
    await scan();
    const battle = (await folderId("Battle"))!;
    const { attempts } = failStagedRemoval();
    // The folder is renamed just before the publish, which then refuses with 409.
    const withLock = libraryLockModel.withLibraryLock;
    vi.spyOn(libraryLockModel, "withLibraryLock").mockImplementationOnce(async (task, options) => {
      await folderService.updateFolder(battle, { name: "Combat" });
      return withLock(task, options);
    });
    await asToken(agent.post("/api/audio/files/upload"), token)
      .field("folder_id", String(battle))
      .attach("files", wav(1), { filename: "a.wav", contentType: "audio/wav" })
      .expect(409);
    expect(attempts).toHaveLength(1);
    expect(await fileRows()).toEqual([]);
  });
});

describe("the library lock", () => {
  test("overlapping holders run one after the other, and a throwing task releases it", async () => {
    const events: string[] = [];
    let entered!: () => void;
    let finish!: () => void;
    const firstEntered = new Promise<void>((resolve) => { entered = resolve; });
    const firstMayFinish = new Promise<void>((resolve) => { finish = resolve; });

    const first = withLibraryLock(async () => {
      events.push("first started");
      entered();
      await firstMayFinish;
      events.push("first finished");
    });
    await firstEntered;
    const second = withLibraryLock(async () => { events.push("second started"); });
    await expect(withLibraryLock(async () => undefined, { timeoutSeconds: 0 }))
      .rejects.toMatchObject({ statusCode: 503 });
    finish();
    await Promise.all([first, second]);
    expect(events).toEqual(["first started", "first finished", "second started"]);

    await expect(withLibraryLock(async () => { throw new Error("task failed"); })).rejects.toThrow("task failed");
    await expect(withLibraryLock(async () => "free", { timeoutSeconds: 0 })).resolves.toBe("free");
  });
});

describe("unique library paths", () => {
  test("a second row with one path, or a second sibling folder with one name, is refused", async () => {
    const insertFile = (relPath: string) => audioPool.execute(
      "INSERT INTO files (name, audio_type, rel_path, folder_id) VALUES ('a', 'music', ?, ?)",
      [relPath, FOLDERS.MUSIC],
    );
    const insertFolder = (name: string) => audioPool.execute(
      "INSERT INTO folders (name, parent_id, folder_type) VALUES (?, ?, 'music')", [name, FOLDERS.MUSIC],
    );
    await insertFile("audio/music/a.wav");
    await expect(insertFile("audio/music/a.wav")).rejects.toMatchObject({ code: "ER_DUP_ENTRY" });
    await insertFolder("Battle");
    await expect(insertFolder("Battle")).rejects.toMatchObject({ code: "ER_DUP_ENTRY" });
    // Names compare like the Linux disk: case matters.
    await insertFile("audio/music/A.wav");
    await insertFolder("battle");
  });
});

describe("the library root override", () => {
  test("TTRPG_PUBLIC_DIR must be absolute and replaces the public directory", () => {
    expect(resolvePublicDir({})).toBe(path.join(rootDir, "public"));
    expect(resolvePublicDir({ TTRPG_PUBLIC_DIR: "/srv/library/" })).toBe("/srv/library/");
    expect(() => resolvePublicDir({ TTRPG_PUBLIC_DIR: "library" })).toThrow(/absolute/);
  });

  test("upload, static serving and scan use only the temp library", async () => {
    const { agent, token, scan } = await session();
    await asToken(agent.post("/api/audio/files/upload"), token)
      .field("folder_id", String(FOLDERS.MUSIC))
      .attach("files", wav(1), { filename: "upload-probe.wav", contentType: "audio/wav" })
      .expect(201);

    expect(await fileRows()).toMatchObject([{ rel_path: "audio/music/upload-probe.wav", duration: 1 }]);
    await fs.access(libraryPath("music/upload-probe.wav"));
    await agent.get("/audio/music/upload-probe.wav").expect(200);
    expect(await scan()).toMatchObject({ filesAdded: 0, filesDeleted: 0, filesMoved: 0 });
    await expect(fs.access(path.join(realLibrary.audioDir, "music", "upload-probe.wav")))
      .rejects.toMatchObject({ code: "ENOENT" });
  });
});
