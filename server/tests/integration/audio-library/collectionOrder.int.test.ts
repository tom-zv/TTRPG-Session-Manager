import { expect, test } from "vitest";
import type { AudioCollectionDTO } from "shared/DTO/audio/collections.js";
import { FOLDERS } from "../../../src/api/audio/folders/constants.js";
import { audioPool } from "../../../src/db.js";
import { createGm } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";

const [a, b, c, d, e] = [41, 23, 37, 12, 19];

async function createPlaylist() {
  const agent = createHttpAgent();
  const { token } = await createGm();
  await audioPool.execute(
    `INSERT INTO files (id, name, audio_type, folder_id) VALUES
       (?, 'A', 'music', ?), (?, 'B', 'music', ?), (?, 'C', 'music', ?), (?, 'D', 'music', ?), (?, 'E', 'music', ?)`,
    [a, FOLDERS.MUSIC, b, FOLDERS.MUSIC, c, FOLDERS.MUSIC, d, FOLDERS.MUSIC, e, FOLDERS.MUSIC],
  );
  const playlists = "/api/audio/collections/playlist";
  const created = await asToken(agent.post(playlists), token).send({ name: "Combat" }).expect(201);
  const id: number = created.body.id;
  const url = `${playlists}/${id}`;
  const files = `${url}/files`;

  async function expectOrder(ids: number[]) {
    const expected = ids.map((id, position) => ({ id, position }));
    const [rows] = await audioPool.execute(
      "SELECT file_id AS id, position FROM collection_files WHERE collection_id = ? ORDER BY position, file_id",
      [id],
    );
    const response = await asToken(agent.get(`${url}?includeFiles=true`), token).expect(200);
    const playlist: AudioCollectionDTO = response.body;
    expect(rows).toEqual(expected);
    expect(playlist.items?.map(({ id, position }) => ({ id, position }))).toEqual(expected);
  }

  return { agent, token, files, expectOrder, id };
}

test("a playlist keeps dense positions through insertion, moves and removal", async () => {
  const { agent, token, files, expectOrder } = await createPlaylist();
  await expectOrder([]);
  await asToken(agent.post(files), token).send({ fileId: a }).expect(201);
  await expectOrder([a]);
  await asToken(agent.post(files), token).send({ fileId: d, position: 1 }).expect(201);
  await expectOrder([a, d]);
  await asToken(agent.post(`${files}/batch`), token).send({ fileIds: [b, c], startPosition: 1 }).expect(201);
  await expectOrder([a, b, c, d]);

  const move = (fileIds: number[], beforeFileId: number | null) =>
    asToken(agent.put(`${files}/order`), token).send({ fileIds, beforeFileId }).expect(200);
  const moved = await move([a], d);
  expect(moved.body).toEqual({ success: true });
  await expectOrder([b, c, a, d]);
  await move([d, b], c);
  await expectOrder([b, d, c, a]);
  await move([b, d], c);
  await expectOrder([b, d, c, a]);
  await move([c, a], b);
  await expectOrder([c, a, b, d]);
  await asToken(agent.delete(`${files}/${a}`), token).expect(200);
  await expectOrder([c, b, d]);
});

test("appending a track after position zero starts at one", async () => {
  const { agent, token, files, expectOrder } = await createPlaylist();
  await asToken(agent.post(files), token).send({ fileId: a }).expect(201);
  await expectOrder([a]);
  const appended = await asToken(agent.post(files), token).send({ fileId: b });
  expect(appended.status).toBe(201);
  await expectOrder([a, b]);
});

test("appending a batch after position zero starts at one", async () => {
  const { agent, token, files, expectOrder } = await createPlaylist();
  await asToken(agent.post(`${files}/batch`), token).send({ fileIds: [a] }).expect(201);
  await expectOrder([a]);
  const appended = await asToken(agent.post(`${files}/batch`), token).send({ fileIds: [b, c] });
  expect(appended.status).toBe(201);
  await expectOrder([a, b, c]);
});

test("moving nonadjacent tracks to the end preserves relative order and repairs gaps", async () => {
  const { agent, token, files, expectOrder, id } = await createPlaylist();
  await asToken(agent.post(`${files}/batch`), token).send({ fileIds: [a, b, c, d, e] }).expect(201);
  await audioPool.execute("UPDATE collection_files SET position = position * 2 WHERE collection_id = ?", [id]);
  const moved = await asToken(agent.put(`${files}/order`), token).send({ fileIds: [d, b], beforeFileId: null });
  expect(moved.status).toBe(200);
  await expectOrder([a, c, e, b, d]);
});

test("invalid moves and stale membership leave the order intact", async () => {
  const { agent, token, files, expectOrder } = await createPlaylist();
  await asToken(agent.post(`${files}/batch`), token).send({ fileIds: [a, b, c] }).expect(201);
  for (const body of [
    { fileIds: [a, a], beforeFileId: null }, { fileIds: [a], beforeFileId: a },
    { fileIds: [], beforeFileId: null }, { fileIds: [a] }, { fileIds: ["1"], beforeFileId: null },
  ]) {
    const rejected = await asToken(agent.put(`${files}/order`), token).send(body);
    expect(rejected.status).toBe(400);
  }
  for (const body of [{ fileIds: [a, d], beforeFileId: null }, { fileIds: [a], beforeFileId: d }]) {
    await asToken(agent.put(`${files}/order`), token).send(body).expect(409);
    await expectOrder([a, b, c]);
  }
});

test("neither an sfx route nor a disguised playlist route can reorder a mixed deck", async () => {
  const { agent, token, id } = await createPlaylist();
  await audioPool.execute("UPDATE collections SET type = 'sfx' WHERE id = ?", [id]);
  await audioPool.execute("INSERT INTO sfx_macros (id, name) VALUES (1, 'Roll')");
  await audioPool.execute("INSERT INTO collection_sfx_macros VALUES (?, 1, 1)", [id]);
  await audioPool.execute("INSERT INTO collection_files (collection_id, file_id, position) VALUES (?, ?, 0), (?, ?, 2)", [id, a, id, b]);
  for (const [type, status] of [["sfx", 400], ["playlist", 404]] as const) {
    await asToken(agent.put(`/api/audio/collections/${type}/${id}/files/order`), token)
      .send({ fileIds: [a], beforeFileId: null }).expect(status);
  }
  const [files] = await audioPool.execute("SELECT file_id, position FROM collection_files WHERE collection_id = ? ORDER BY position", [id]);
  const [macros] = await audioPool.execute("SELECT macro_id, position FROM collection_sfx_macros WHERE collection_id = ?", [id]);
  expect(files).toEqual([{ file_id: a, position: 0 }, { file_id: b, position: 2 }]);
  expect(macros).toEqual([{ macro_id: 1, position: 1 }]);
});
