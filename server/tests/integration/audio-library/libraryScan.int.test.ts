import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { RowDataPacket } from "mysql2";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { AudioCollectionDTO } from "shared/DTO/audio/collections.js";
import fileModel from "../../../src/api/audio/files/fileModel.js";
import { FOLDERS } from "../../../src/api/audio/folders/constants.js";
import folderService from "../../../src/api/audio/folders/folderService.js";
import libraryLockModel, { withLibraryLock } from "../../../src/api/audio/libraryLockModel.js";
import { resolvePublicDir, rootDir, serverConfig } from "../../../src/config/server-config.js";
import { audioPool } from "../../../src/db.js";
import { downloadDirectUrl } from "../../../src/services/fileDownload/downloadFunctions.js";
import { createGm } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";

// Every test runs on its own temp library, as TTRPG_PUBLIC_DIR gives a server or a browser check.
const realLibrary = { publicDir: serverConfig.publicDir, audioDir: serverConfig.audioDir };
let libraryRoot: string;

beforeEach(async () => {
  libraryRoot = await fs.mkdtemp(path.join(tmpdir(), "ttrpg-public-"));
  const publicDir = resolvePublicDir({ TTRPG_PUBLIC_DIR: libraryRoot });
  Object.assign(serverConfig, { publicDir, audioDir: path.join(publicDir, "audio") });
  // The seed folders' directories: a scan deletes a seed row whose directory is missing.
  for (const folder of ["music", "sfx", "ambience", "upload"]) {
    await fs.mkdir(path.join(serverConfig.audioDir, folder), { recursive: true });
  }
});

afterEach(async () => {
  vi.restoreAllMocks();
  Object.assign(serverConfig, realLibrary);
  await fs.rm(libraryRoot, { recursive: true, force: true });
});

/** A real PCM WAV of whole seconds, so the scan reads a known duration. */
function wav(seconds: number): Buffer {
  const bytes = seconds * 16000;
  const data = Buffer.alloc(44 + bytes);
  data.write("RIFF", 0);
  data.writeUInt32LE(data.length - 8, 4);
  data.write("WAVEfmt ", 8);
  data.writeUInt32LE(16, 16);
  data.writeUInt16LE(1, 20);
  data.writeUInt16LE(1, 22);
  data.writeUInt32LE(8000, 24);
  data.writeUInt32LE(16000, 28);
  data.writeUInt16LE(2, 32);
  data.writeUInt16LE(16, 34);
  data.write("data", 36);
  data.writeUInt32LE(bytes, 40);
  return data;
}

const libraryPath = (relPath: string) => path.join(serverConfig.audioDir, relPath);

async function writeAudio(relPath: string, content: Buffer | string = wav(2)) {
  await fs.mkdir(path.dirname(libraryPath(relPath)), { recursive: true });
  await fs.writeFile(libraryPath(relPath), content);
}

async function moveAudio(from: string, to: string) {
  await fs.mkdir(path.dirname(libraryPath(to)), { recursive: true });
  await fs.rename(libraryPath(from), libraryPath(to));
}

interface FileRow extends RowDataPacket {
  id: number;
  name: string;
  rel_path: string;
  folder_id: number;
  duration: number | null;
}

async function fileRows(): Promise<FileRow[]> {
  const [rows] = await audioPool.execute<FileRow[]>(
    "SELECT id, name, rel_path, folder_id, duration FROM files ORDER BY rel_path",
  );
  return rows;
}

async function folderId(name: string): Promise<number | undefined> {
  const [rows] = await audioPool.execute<RowDataPacket[]>("SELECT id FROM folders WHERE name = ?", [name]);
  return rows[0]?.id;
}

async function session() {
  const agent = createHttpAgent();
  const { token } = await createGm();
  const scan = async () => {
    const response = await asToken(agent.post("/api/audio/files/scan"), token).expect(200);
    return response.body;
  };
  const createPlaylist = async (fileIds: number[]) => {
    const playlists = "/api/audio/collections/playlist";
    const created = await asToken(agent.post(playlists), token).send({ name: "Combat" }).expect(201);
    const url = `${playlists}/${created.body.id}`;
    for (const fileId of fileIds) {
      await asToken(agent.post(`${url}/files`), token).send({ fileId }).expect(201);
    }
    return async () => {
      const response = await asToken(agent.get(`${url}?includeFiles=true`), token).expect(200);
      const playlist: AudioCollectionDTO = response.body;
      return playlist.items?.map(({ id, position }) => ({ id, position }));
    };
  };
  return { agent, token, scan, createPlaylist };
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
      filesAdded: 0, filesDeleted: 0, filesMoved: 1, foldersAdded: 1, foldersDeleted: 0, skipped: [],
    });

    expect(await fileRows()).toEqual([
      { ...b },
      { ...a, rel_path: "audio/music/Camp/a.wav", folder_id: await folderId("Camp") },
    ]);
    expect(await members()).toEqual([{ id: a.id, position: 0 }, { id: b.id, position: 1 }]);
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
    expect(await scan()).toMatchObject({ filesAdded: 3, filesDeleted: 2, filesMoved: 0 });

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
    expect(await scan()).toMatchObject({ filesAdded: 1, filesDeleted: 2, filesMoved: 0 });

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
    const before = await fileRows();
    const members = await createPlaylist([before[0].id]);

    // Without the abort, a.wav would be deleted as missing and `Locked` added.
    await fs.rm(libraryPath("music/Battle/a.wav"));
    await writeAudio("music/Locked/b.wav");
    await fs.chmod(libraryPath("music/Locked"), 0o000);
    try {
      const response = await asToken(agent.post("/api/audio/files/scan"), token);
      expect(response.status).toBeGreaterThanOrEqual(500);
    } finally {
      await fs.chmod(libraryPath("music/Locked"), 0o755);
    }

    expect(await fileRows()).toEqual(before);
    expect(await folderId("Locked")).toBeUndefined();
    expect(await members()).toEqual([{ id: before[0].id, position: 0 }]);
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

  /** Rename the folder's row as PATCH /folders/:id does today (the directory stays) just before the
   *  next lock holder, the transfer's publish, runs. */
  function renameBeforeNextPublish(id: number) {
    const withLock = libraryLockModel.withLibraryLock;
    vi.spyOn(libraryLockModel, "withLibraryLock").mockImplementationOnce(async (task, options) => {
      await folderService.updateFolder(id, "Combat");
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
    expect(await fs.readdir(libraryPath("music/Battle"))).toEqual([]);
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
    expect(await fs.readdir(libraryPath("music/Battle"))).toEqual([]);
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
      await folderService.updateFolder(battle, "Combat");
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
