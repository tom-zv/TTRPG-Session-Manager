import fs from "node:fs/promises";
import { expect, test, vi } from "vitest";
import fileModel from "../../../src/api/audio/files/fileModel.js";
import { FOLDERS } from "../../../src/api/audio/folders/constants.js";
import { audioPool } from "../../../src/db.js";
import { fileRows, libraryPath, session, useTempLibrary, writeAudio } from "../../support/audioLibrary.js";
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
  vi.spyOn(fileModel, "moveAudioFile").mockImplementationOnce(fileModel.moveAudioFile)
    .mockRejectedValueOnce(new Error("write failed"));
  await asToken(agent.post(`${files}/move`), token)
    .send({ fileIds: rows.map(({ id }) => id), folderId: FOLDERS.SFX }).expect(500);
  expect(await fileRows()).toEqual(rows);
  expect(await fs.readdir(libraryPath("sfx"))).toEqual([]);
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
