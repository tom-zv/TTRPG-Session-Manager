import fs from "node:fs/promises";
import { expect, test, vi } from "vitest";
import fileModel from "../../../src/api/audio/files/fileModel.js";
import folderModel from "../../../src/api/audio/folders/folderModel.js";
import libraryLockModel from "../../../src/api/audio/libraryLockModel.js";
import { downloadDirectUrl } from "../../../src/services/fileDownload/downloadFunctions.js";
import { FOLDERS } from "../../../src/api/audio/folders/constants.js";
import type { RowDataPacket } from "mysql2";
import { audioPool, withTransaction } from "../../../src/db.js";
import { fileRows, folderId, libraryPath, session, useTempLibrary, wav, writeAudio } from "../../support/audioLibrary.js";
import { asToken } from "../../support/http.js";

useTempLibrary();

const files = "/api/audio/files";

test("moving a batch keeps the original identities, types, names and playlist order at playable paths", async () => {
  const { agent, token, scan, createPlaylist } = await session();
  await writeAudio("music/a.wav");
  await writeAudio("music/b.wav");
  await scan();
  const [a, b] = await fileRows();
  const playlist = await createPlaylist([a.id, b.id]);
  const res = await asToken(agent.post(`${files}/move`), token)
    .send({ fileIds: [b.id, a.id], folderId: FOLDERS.SFX }).expect(200);
  expect(res.body.files).toMatchObject([b, a].map(({ id, name }) => ({
    id, name, path: `audio/sfx/${name}.wav`, folderId: FOLDERS.SFX, audioType: "music",
  })));
  expect(await fs.readdir(libraryPath("music"))).toEqual([]);
  for (const file of res.body.files) await agent.get(`/${file.path}`).expect(200);
  expect(await scan()).toMatchObject({ filesAdded: 0, filesMoved: 0, filesDeleted: 0 });
  expect(await playlist()).toEqual([{ id: a.id, position: 0 }, { id: b.id, position: 1 }]);
});

test("a collision on disk, in a stale row or within the batch refuses the entire move", async () => {
  const { agent, token, scan } = await session();
  for (const file of ["music/a", "music/b", "music/c", "sfx/c", "upload/a"]) await writeAudio(file + ".wav");
  await scan();
  const rows = await fileRows();
  const [a, b, c, , otherA] = rows;
  const move = (fileIds: number[]) => asToken(agent.post(`${files}/move`), token)
    .send({ fileIds, folderId: FOLDERS.SFX }).expect(400);
  await fs.unlink(libraryPath("sfx/c.wav"));
  await move([a.id, b.id, c.id]);
  await move([a.id, b.id, otherA.id]);
  await writeAudio("sfx/b.wav", "unscanned");
  await move([a.id, b.id]);
  expect(await fs.readFile(libraryPath("sfx/b.wav"), "utf8")).toBe("unscanned");
  expect(await fs.readdir(libraryPath("sfx"))).toEqual(["b.wav"]);
  expect((await fs.readdir(libraryPath("music"))).sort()).toEqual(["a.wav", "b.wav", "c.wav"]);
  expect(await fileRows()).toEqual(rows);
});

test("a failed second write rolls back the first move and removes all new links", async () => {
  const { agent, token, scan } = await session();
  await writeAudio("music/a.wav");
  await writeAudio("music/b.wav");
  await scan();
  const rows = await fileRows();
  // Its row still exists. The move must also undo the creation of the missing target directory.
  await fs.rmdir(libraryPath("sfx"));
  vi.spyOn(fileModel, "moveAudioFile").mockImplementationOnce(fileModel.moveAudioFile)
    .mockRejectedValueOnce(new Error("write failed"));
  await asToken(agent.post(`${files}/move`), token)
    .send({ fileIds: rows.map(({ id }) => id), folderId: FOLDERS.SFX }).expect(500);
  expect(await fileRows()).toEqual(rows);
  await expect(fs.access(libraryPath("sfx"))).rejects.toMatchObject({ code: "ENOENT" });
  expect((await fs.readdir(libraryPath("music"))).sort()).toEqual(["a.wav", "b.wav"]);
});

test("an unchanged scanned name is a no-op and both edits return file DTOs", async () => {
  const { agent, token, scan } = await session();
  await writeAudio("music/#1.wav");
  await scan();
  const [a] = await fileRows();
  const edit = (name: string) => asToken(agent.put(`${files}/${a.id}`), token).send({ name }).expect(200);
  expect((await edit("#1")).body).toMatchObject({ id: a.id, path: a.rel_path, name: "#1", folderId: FOLDERS.MUSIC });
  expect((await edit("Bell")).body).toMatchObject({ id: a.id, path: "audio/music/Bell.wav", name: "Bell" });
  expect(await fs.readdir(libraryPath("music"))).toEqual(["Bell.wav"]);
});

test("a sound and a macro keep the icon chosen for them, through a rename and back to automatic", async () => {
  const { agent, token, scan } = await session();
  await writeAudio("sfx/Roll.wav");
  await scan();
  const [file] = await fileRows();
  await audioPool.execute("INSERT INTO collections (id, name, type) VALUES (1, 'Deck', 'sfx')");
  await audioPool.execute("INSERT INTO collection_files (collection_id, file_id, position) VALUES (1, ?, 0)", [file.id]);
  await audioPool.execute("INSERT INTO sfx_macros (id, name) VALUES (1, 'Charge')");
  await audioPool.execute("INSERT INTO collection_sfx_macros VALUES (1, 1, 1)");
  const put = (url: string, body: object, status = 200) => asToken(agent.put(url), token).send(body).expect(status);
  const icons = async () => (await asToken(agent.get("/api/audio/collections/sfx/1?includeFiles=true"), token).expect(200))
    .body.items.map((item: { icon?: string }) => item.icon);

  // The dialog sends an unchanged name along with the icon.
  expect((await put(`${files}/${file.id}`, { name: "Roll", icon: "GiDrum" })).body).toMatchObject({ icon: "GiDrum" });
  await put("/api/audio/macro/1", { icon: "none" });
  expect(await icons()).toEqual(["GiDrum", "none"]);
  await put(`${files}/${file.id}`, { icon: "GiNoSuchIcon" }, 400);
  await put("/api/audio/macro/1", { icon: 7 }, 400);
  await put(`${files}/${file.id}`, { name: "Thunder" });
  expect(await icons()).toEqual(["GiDrum", "none"]);
  await put(`${files}/${file.id}`, { icon: null });
  await put("/api/audio/macro/1", { icon: null });
  expect(await icons()).toEqual([undefined, undefined]);
});

test("file deletion commits before unlinking and closes gaps across files and macros", async () => {
  const { agent, token, scan } = await session();
  for (const name of ["a", "b", "c"]) await writeAudio(`music/${name}.wav`);
  await scan();
  const [a, b, c] = await fileRows();
  await audioPool.execute("INSERT INTO collections (id, name, type) VALUES (1, 'Deck', 'sfx')");
  await audioPool.execute("INSERT INTO sfx_macros (id, name) VALUES (1, 'Roll')");
  await audioPool.execute("INSERT INTO collection_sfx_macros VALUES (1, 1, 1)");
  await audioPool.execute(
    "INSERT INTO collection_files (collection_id, file_id, position) VALUES (1, ?, 0), (1, ?, 2), (1, ?, 3)",
    [a.id, b.id, c.id]
  );
  const remove = () => asToken(agent.delete(files), token).send({ fileIds: [a.id, b.id] });
  vi.spyOn(fileModel, "deleteLibraryFiles").mockRejectedValueOnce(new Error("write failed"));
  await remove().expect(500);
  expect((await fs.readdir(libraryPath("music"))).sort()).toEqual(["a.wav", "b.wav", "c.wav"]);
  expect((await remove().expect(200)).body).toEqual({ success: true, deletedCount: 2 });
  expect(await fs.readdir(libraryPath("music"))).toEqual(["c.wav"]);
  expect((await audioPool.query("SELECT file_id, position FROM collection_files"))[0])
    .toEqual([{ file_id: c.id, position: 1 }]);
  expect((await audioPool.query("SELECT position FROM collection_sfx_macros"))[0]).toEqual([{ position: 0 }]);
});

function waitForLock(table: string, count = 1) {
  return vi.waitFor(async () => {
    const [waits] = await audioPool.execute<RowDataPacket[]>(
      `SELECT DISTINCT w.REQUESTING_ENGINE_TRANSACTION_ID FROM performance_schema.data_lock_waits w
       JOIN performance_schema.data_locks l ON l.ENGINE_LOCK_ID = w.REQUESTING_ENGINE_LOCK_ID
       WHERE l.OBJECT_SCHEMA = 'audio' AND l.OBJECT_NAME = ?`, [table],
    );
    expect(waits).toHaveLength(count);
  });
}

test("Scan keeps a missing file added to a board while it waits for the file lock", async () => {
  const { scan } = await session();
  await writeAudio("sfx/pad.wav");
  await scan();
  const [pad] = await fileRows();
  await fs.rm(libraryPath("sfx/pad.wav"));
  await audioPool.execute("INSERT INTO collections (id, name, type) VALUES (1, 'Deck', 'sfx')");

  const { pending } = await withTransaction(audioPool, async connection => {
    await connection.execute("SELECT id FROM files WHERE id = ? FOR SHARE", [pad.id]);
    const pending = scan();
    await waitForLock("files");
    await connection.execute("INSERT INTO collection_files (collection_id, file_id, position) VALUES (1, ?, 0)", [pad.id]);
    return { pending };
  });
  expect(await pending).toMatchObject({ deletedFileIds: [], missing: { fileIds: [pad.id], collections: 1 } });
  expect(await fileRows()).toEqual([pad]);
});

test("deletion closes a board gap even when another tab adds the file at the front while deletion waits", async () => {
  const { agent, token, scan } = await session();
  await writeAudio("sfx/first.wav");
  await writeAudio("sfx/keep.wav");
  await scan();
  const [first, keep] = await fileRows();
  await audioPool.execute("INSERT INTO collections (id, name, type) VALUES (1, 'Deck', 'sfx')");
  // With only one collection MySQL may scan and lock the whole parent table, masking the race.
  await audioPool.query("INSERT INTO collections (name, type) VALUES ?", [
    Array.from({ length: 20 }, (_, i) => [`Other ${i}`, "sfx"]),
  ]);
  const pads = "/api/audio/collections/sfx/1/files";
  await asToken(agent.post(pads), token).send({ fileId: keep.id }).expect(201);

  // Hold the old pad so the add has the file locked but cannot yet shift the board.
  const requests = await withTransaction(audioPool, async blocker => {
    await blocker.execute("SELECT * FROM collection_files WHERE collection_id = 1 AND file_id = ? FOR UPDATE", [keep.id]);
    const add = asToken(agent.post(pads), token).send({ fileId: first.id, position: 0 }).then(res => res.status);
    await waitForLock("collection_files");
    const remove = asToken(agent.delete(files), token).send({ fileIds: [first.id] }).then(res => res.status);
    await waitForLock("files");
    return [add, remove];
  });
  expect(await Promise.all(requests)).toEqual([201, 200]);
  expect((await audioPool.query("SELECT file_id, position FROM collection_files"))[0])
    .toEqual([{ file_id: keep.id, position: 0 }]);
  expect(await fs.readdir(libraryPath("sfx"))).toEqual(["keep.wav"]);
});

test("an add waiting for a batch deletion leaves the board free for the deletion to finish", async () => {
  const { agent, token, scan } = await session();
  await writeAudio("sfx/a.wav");
  await writeAudio("sfx/b.wav");
  await scan();
  const [first, second] = (await fileRows()).sort((a, b) => a.id - b.id);
  await audioPool.execute("INSERT INTO collections (id, name, type) VALUES (1, 'Deck', 'sfx')");
  const pads = "/api/audio/collections/sfx/1/files";
  await asToken(agent.post(pads), token).send({ fileId: second.id }).expect(201);

  const requests = await withTransaction(audioPool, async blocker => {
    await blocker.execute("SELECT id FROM files WHERE id = ? FOR UPDATE", [second.id]);
    const remove = asToken(agent.delete(files), token).send({ fileIds: [second.id, first.id] }).then(res => res.status);
    await waitForLock("files");
    // Deletion holds the first file and needs the board next. Taking the board before the
    // shared file lock here would create a cycle as soon as the second file is free.
    const add = asToken(agent.post(pads), token).send({ fileId: first.id }).then(res => res.status);
    await waitForLock("files", 2);
    return [remove, add];
  });
  expect(await Promise.all(requests)).toEqual([200, 404]);
  expect(await fileRows()).toEqual([]);
});

const folders = "/api/audio/folders";

async function nestedLibrary() {
  const http = await session();
  await writeAudio("music/Battle/a.wav");
  await writeAudio("music/Battle/Deep/b.wav");
  await writeAudio("music/Camp/c.wav");
  await http.scan();
  const battle = (await folderId("Battle"))!;
  const deep = (await folderId("Deep"))!;
  const url = `${folders}/${battle}`;
  const patch = (change: object) => asToken(http.agent.patch(url), http.token).send(change);
  return { ...http, battle, deep, url, patch, rows: await fileRows() };
}

test("renaming then moving a folder updates every descendant path without changing folder or file identity", async () => {
  const { agent, battle, deep, patch, rows, scan, createPlaylist } = await nestedLibrary();
  const [b, a, c] = rows;
  const playlist = await createPlaylist([a.id, b.id, c.id]);
  const rename = await patch({ name: "Combat" }).expect(200);
  expect(rename.body.folder).toEqual({ id: battle, name: "Combat", type: "music", parentId: FOLDERS.MUSIC });
  await agent.get("/audio/music/Combat/Deep/b.wav").expect(200);
  const moved = await patch({ parentId: FOLDERS.SFX }).expect(200);
  expect(moved.body.folder).toEqual({ ...rename.body.folder, parentId: FOLDERS.SFX });
  expect(moved.body.files).toHaveLength(2);
  expect(moved.body.files).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: a.id, folderId: battle, path: "audio/sfx/Combat/a.wav", audioType: "music" }),
    expect.objectContaining({ id: b.id, folderId: deep, path: "audio/sfx/Combat/Deep/b.wav", audioType: "music" }),
  ]));
  expect(await fs.readdir(libraryPath("music"))).toEqual(["Camp"]);
  for (const file of moved.body.files) await agent.get(`/${file.path}`).expect(200);
  expect(await scan()).toMatchObject({ filesAdded: 0, filesMoved: 0, filesDeleted: 0, foldersAdded: 0, foldersDeleted: 0 });
  expect(await playlist()).toEqual([a, b, c].map(({ id }, position) => ({ id, position })));
});

test("seeds, cycles, sibling conflicts, unscanned directories and a too-long descendant path leave the tree untouched", async () => {
  const { agent, token, battle, deep, patch, rows } = await nestedLibrary();
  await fs.mkdir(libraryPath("music/Unscanned"));
  for (const change of [
    { name: "Camp" }, { name: "Unscanned" }, { parentId: battle }, { parentId: deep }, { name: ".." },
  ]) await patch(change).expect(400);
  await asToken(agent.patch(`${folders}/${FOLDERS.MUSIC}`), token).send({ name: "Songs" }).expect(400);
  await asToken(agent.delete(`${folders}/${FOLDERS.MUSIC}?contents=true`), token).expect(400);
  expect(await fileRows()).toEqual(rows);

  const longName = "x".repeat(115);
  await writeAudio(`music/Battle/Deep/${longName}.wav`);
  await asToken(agent.post(`${files}/scan`), token).expect(200);
  const before = await fileRows();
  await patch({ name: "y".repeat(128) }).expect(400);
  expect(await fileRows()).toEqual(before);
  await fs.access(libraryPath(`music/Battle/Deep/${longName}.wav`));
  expect(await folderId("Battle")).toBe(battle);
});

test("a failed descendant write restores the directory and rolls back the folder and file rows", async () => {
  const { patch, battle, rows } = await nestedLibrary();
  vi.spyOn(fileModel, "moveAudioFile").mockImplementationOnce(fileModel.moveAudioFile)
    .mockRejectedValueOnce(new Error("write failed"));
  await patch({ name: "Combat", parentId: FOLDERS.SFX }).expect(500);
  expect(await folderId("Battle")).toBe(battle);
  expect(await fileRows()).toEqual(rows);
  await fs.access(libraryPath("music/Battle/Deep/b.wav"));
  expect(await fs.readdir(libraryPath("sfx"))).toEqual([]);
});

test("a missing directory is reported while the folder and file rows still move", async () => {
  const { agent, token, url, patch, battle, rows } = await nestedLibrary();
  await fs.rm(libraryPath("music/Battle"), { recursive: true });
  const usage = await asToken(agent.get(`${url}/usage`), token).expect(200);
  expect(usage.body).toMatchObject({ files: 2, unscannedFiles: 0 });
  const response = await patch({ name: "Combat" }).expect(200);
  expect(response.body.missingDirectory).toBe(true);
  expect(await folderId("Combat")).toBe(battle);
  const updated = await fileRows();
  expect(updated).toHaveLength(rows.length);
  for (const row of rows) {
    expect(updated).toContainEqual({ ...row, rel_path: row.rel_path.replace("Battle", "Combat") });
  }
});

test("usage counts unscanned audio separately from rows and memberships before confirmed deletion", async () => {
  const { agent, token, url, rows, createPlaylist } = await nestedLibrary();
  const [b, a, c] = rows;
  const playlist = await createPlaylist([a.id, b.id, c.id]);
  await audioPool.execute("INSERT INTO sfx_macros (id, name) VALUES (1, 'Roll')");
  await audioPool.execute("INSERT INTO sfx_macro_files (macro_id, file_id) VALUES (1, ?), (1, ?)", [b.id, c.id]);
  await fs.rename(libraryPath("music/Battle/a.wav"), libraryPath("music/Battle/renamed.wav"));
  await writeAudio("music/Battle/Deep/New/b.WAV");
  await writeAudio("music/Battle/Deep/notes.txt", "notes");
  await writeAudio("music/Camp/other.wav");
  const usage = await asToken(agent.get(`${url}/usage`), token).expect(200);
  expect(usage.body).toEqual({ folders: 2, files: 2, unscannedFiles: 2, memberships: 3 });
  await asToken(agent.delete(url), token).expect(400);
  expect(await fileRows()).toEqual(rows);
  const remove = () => asToken(agent.delete(`${url}?contents=true`), token);
  vi.spyOn(folderModel, "deleteFolders").mockRejectedValueOnce(new Error("write failed"));
  await remove().expect(500);
  expect(await fileRows()).toEqual(rows);
  expect(await playlist()).toHaveLength(3);
  await fs.access(libraryPath("music/Battle/Deep/b.wav"));
  expect((await remove().expect(200)).body).toMatchObject({ deletedCount: 2, success: true });
  expect(await fileRows()).toEqual([c]);
  expect(await folderId("Battle")).toBeUndefined();
  expect(await folderId("Deep")).toBeUndefined();
  expect(await playlist()).toEqual([{ id: c.id, position: 0 }]);
  expect((await audioPool.query("SELECT file_id FROM sfx_macro_files"))[0]).toEqual([{ file_id: c.id }]);
  expect(await fs.readdir(libraryPath("music"))).toEqual(["Camp"]);
});

test("a download staged before the folder deletion cannot publish into the removed subtree", async () => {
  const { agent, token, url, deep, rows } = await nestedLibrary();
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(new Uint8Array(wav(1)), {
    headers: { "content-type": "audio/wav" },
  }));
  const lock = libraryLockModel.withLibraryLock;
  vi.spyOn(libraryLockModel, "withLibraryLock").mockImplementationOnce(async (task, options) => {
    await asToken(agent.delete(`${url}?contents=true`), token).expect(200);
    return lock(task, options);
  });
  await expect(downloadDirectUrl(
    { name: "Track", url: "https://example.com/track.wav", folder_id: deep },
    libraryPath("music/Battle/Deep"),
  )).rejects.toMatchObject({ statusCode: 404 });
  expect(await fileRows()).toEqual([rows[2]]);
  expect(await fs.readdir(libraryPath("music"))).toEqual(["Camp"]);
});

test("replacing a scanned ancestor with a symlink cannot redirect a deletion to another folder", async () => {
  const { agent, token, deep, rows } = await nestedLibrary();
  await fs.rename(libraryPath("music/Battle"), libraryPath("music/Elsewhere"));
  await fs.symlink(libraryPath("music/Elsewhere"), libraryPath("music/Battle"));
  await asToken(agent.get(`${folders}/${deep}/usage`), token).expect(400);
  await asToken(agent.delete(`${folders}/${deep}?contents=true`), token).expect(400);
  await asToken(agent.delete(files), token).send({ fileIds: [rows[0].id] }).expect(400);
  expect(await fileRows()).toEqual(rows);
  await fs.access(libraryPath("music/Elsewhere/Deep/b.wav"));
});
