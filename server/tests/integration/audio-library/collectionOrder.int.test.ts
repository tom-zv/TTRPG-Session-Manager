import { expect, test } from "vitest";
import type { AudioCollectionDTO } from "shared/DTO/audio/collections.js";
import { FOLDERS } from "../../../src/api/audio/folders/constants.js";
import { audioPool } from "../../../src/db.js";
import { createGm } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";

const [a, b, c, d] = [41, 23, 37, 12];

async function createPlaylist() {
  const agent = createHttpAgent();
  const { token } = await createGm();
  await audioPool.execute(
    `INSERT INTO files (id, name, audio_type, folder_id) VALUES
       (?, 'A', 'music', ?), (?, 'B', 'music', ?), (?, 'C', 'music', ?), (?, 'D', 'music', ?)`,
    [a, FOLDERS.MUSIC, b, FOLDERS.MUSIC, c, FOLDERS.MUSIC, d, FOLDERS.MUSIC],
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

  return { agent, token, files, expectOrder };
}

test("a playlist keeps dense positions through insertion, moves, a rejected edit and removal", async () => {
  const { agent, token, files, expectOrder } = await createPlaylist();
  await expectOrder([]);
  await asToken(agent.post(files), token).send({ fileId: a }).expect(201);
  await expectOrder([a]);
  await asToken(agent.post(files), token).send({ fileId: d, position: 1 }).expect(201);
  await expectOrder([a, d]);
  await asToken(agent.post(`${files}/batch`), token).send({ fileIds: [b, c], startPosition: 1 }).expect(201);
  await expectOrder([a, b, c, d]);

  // Targets refer to gaps in the original order, before removing the moving tracks.
  await asToken(agent.put(`${files}/${a}/position`), token).send({ targetPosition: 3 }).expect(200);
  await expectOrder([b, c, a, d]);
  await asToken(agent.put(`${files}/${d}/position`), token).send({ targetPosition: 1 }).expect(200);
  await expectOrder([b, d, c, a]);

  const range = { sourceStartPosition: 0, sourceEndPosition: 1 };
  const rejected = await asToken(agent.put(`${files}/positions`), token).send(range);
  expect(rejected.status).toBe(400);
  await expectOrder([b, d, c, a]);
  await asToken(agent.put(`${files}/positions`), token).send({ ...range, targetPosition: 4 }).expect(200);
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
