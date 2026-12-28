import { afterEach, expect, test, vi } from "vitest";
import type { RowDataPacket } from "mysql2";
import type { AudioCollectionDTO } from "shared/DTO/audio/collections.js";
import { FOLDERS } from "../../../src/api/audio/folders/constants.js";
import { audioPool } from "../../../src/db.js";
import { createGm } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";

const [a, b, c, d, e, f, g] = [41, 23, 37, 12, 19, 53, 61];

afterEach(() => { vi.restoreAllMocks(); });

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

type CollectionKind = "sfx" | "playlist" | "ambience";
type StoredFileRow = RowDataPacket & { file_id: number; position: number; volume: number; active: number };
type StoredMacroRow = RowDataPacket & { macro_id: number; position: number };

async function createCollections() {
  const agent = createHttpAgent();
  const { token } = await createGm();
  await audioPool.execute(
    `INSERT INTO files (id, name, audio_type, folder_id) VALUES
       (?, 'A', 'sfx', ?), (?, 'B', 'sfx', ?), (?, 'C', 'sfx', ?), (?, 'D', 'sfx', ?),
       (?, 'E', 'sfx', ?), (?, 'F', 'sfx', ?), (?, 'G', 'sfx', ?)`,
    [a, FOLDERS.SFX, b, FOLDERS.SFX, c, FOLDERS.SFX, d, FOLDERS.SFX, e, FOLDERS.SFX, f, FOLDERS.SFX, g, FOLDERS.SFX],
  );
  await audioPool.execute("INSERT INTO sfx_macros (id, name) VALUES (1, 'M1'), (2, 'M2'), (3, 'M3')");
  await audioPool.execute(
    `INSERT INTO collections (id, name, type) VALUES
       (1, 'Mixed', 'sfx'), (2, 'EmptySingle', 'sfx'), (3, 'EmptyBatch', 'sfx'),
       (4, 'Other', 'sfx'), (5, 'Songs', 'playlist'), (6, 'Weather', 'ambience')`,
  );
  await audioPool.execute(
    "INSERT INTO collection_files (collection_id, file_id, position, volume, active) VALUES (1, ?, 0, 0.25, 1), (1, ?, 2, 0.75, 1), (4, ?, 0, 1, 0)",
    [a, b, a],
  );
  await audioPool.execute(
    "INSERT INTO collection_sfx_macros (collection_id, macro_id, position) VALUES (1, 1, 1), (1, 2, 3), (4, 1, 1)",
  );

  const postFile = (type: string, id: number | string, body?: object) =>
    asToken(agent.post(`/api/audio/collections/${type}/${id}/files`), token).send(body);
  const postBatch = (type: string, id: number | string, body?: object) =>
    asToken(agent.post(`/api/audio/collections/${type}/${id}/files/batch`), token).send(body);

  async function readStored(id: number) {
    const [fileRows] = await audioPool.execute<StoredFileRow[]>(
      "SELECT file_id, position, volume, active FROM collection_files WHERE collection_id = ? ORDER BY position, file_id",
      [id],
    );
    const [macroRows] = await audioPool.execute<StoredMacroRow[]>(
      "SELECT macro_id, position FROM collection_sfx_macros WHERE collection_id = ? ORDER BY position, macro_id",
      [id],
    );
    return { fileRows, macroRows };
  }

  async function board(type: CollectionKind, id: number) {
    const { fileRows, macroRows } = await readStored(id);
    const stored = [
      ...fileRows.map(row => ({ token: `f${row.file_id}`, position: row.position, kind: 0, id: row.file_id })),
      ...macroRows.map(row => ({ token: `m${row.macro_id}`, position: row.position, kind: 1, id: row.macro_id })),
    ].sort((x, y) => x.position - y.position || x.kind - y.kind || x.id - y.id);
    const dense = stored.map(({ token: entry }, position) => ({ token: entry, position }));
    expect(stored.map(({ token: entry, position }) => ({ token: entry, position }))).toEqual(dense);

    const response = await asToken(
      agent.get(`/api/audio/collections/${type}/${id}?includeFiles=true`),
      token,
    ).expect(200);
    const collection: AudioCollectionDTO = response.body;
    expect(
      (collection.items ?? []).map(item => ({
        token: `${item.type === "macro" ? "m" : "f"}${item.id}`,
        position: item.position,
      })),
    ).toEqual(dense);
    return stored.map(entry => entry.token);
  }

  return { agent, token, postFile, postBatch, readStored, board };
}

test("empty sfx boards start at position zero for single and batch adds, then append densely", async () => {
  const { postFile, postBatch, board } = await createCollections();

  await postFile("sfx", 2, { fileId: a }).expect(201);
  expect(await board("sfx", 2)).toEqual([`f${a}`]);
  await postFile("sfx", 2, { fileId: b, position: null }).expect(201);
  expect(await board("sfx", 2)).toEqual([`f${a}`, `f${b}`]);

  const firstBatch = await postBatch("sfx", 3, { fileIds: [a, b] }).expect(201);
  expect(firstBatch.body.message).toContain("2");
  expect(await board("sfx", 3)).toEqual([`f${a}`, `f${b}`]);
  const appendedBatch = await postBatch("sfx", 3, { fileIds: [c], startPosition: null }).expect(201);
  expect(appendedBatch.body.message).toContain("1");
  expect(await board("sfx", 3)).toEqual([`f${a}`, `f${b}`, `f${c}`]);
});

test("inserting into a mixed soundboard at front, middle, end and beyond keeps relative order and spares other boards", async () => {
  const { postFile, postBatch, board } = await createCollections();

  await postFile("sfx", 1, { fileId: c, position: 0 }).expect(201);
  expect(await board("sfx", 1)).toEqual([`f${c}`, `f${a}`, "m1", `f${b}`, "m2"]);

  await postBatch("sfx", 1, { fileIds: [d, e], startPosition: 2 }).expect(201);
  expect(await board("sfx", 1)).toEqual([`f${c}`, `f${a}`, `f${d}`, `f${e}`, "m1", `f${b}`, "m2"]);

  await postFile("sfx", 1, { fileId: f, position: 7 }).expect(201);
  expect(await board("sfx", 1)).toEqual([`f${c}`, `f${a}`, `f${d}`, `f${e}`, "m1", `f${b}`, "m2", `f${f}`]);

  await postFile("sfx", 1, { fileId: g, position: 999 }).expect(201);
  expect(await board("sfx", 1)).toEqual([`f${c}`, `f${a}`, `f${d}`, `f${e}`, "m1", `f${b}`, "m2", `f${f}`, `f${g}`]);

  await postBatch("sfx", 2, { fileIds: [c, d], startPosition: 2_147_483_647 }).expect(201);
  expect(await board("sfx", 2)).toEqual([`f${c}`, `f${d}`]);

  expect(await board("sfx", 4)).toEqual([`f${a}`, "m1"]);
});

test("a file add repairs a board stored from position one with a gap and a shared position", async () => {
  const { postFile, board } = await createCollections();
  await audioPool.execute("UPDATE collection_files SET position = CASE file_id WHEN ? THEN 1 ELSE 4 END WHERE collection_id = 1", [a]);
  await audioPool.execute("UPDATE collection_sfx_macros SET position = CASE macro_id WHEN 1 THEN 4 ELSE 7 END WHERE collection_id = 1");
  await postFile("sfx", 1, { fileId: c, position: 4 }).expect(201);
  expect(await board("sfx", 1)).toEqual([`f${a}`, `f${c}`, `f${b}`, "m1", "m2"]);
});

test("a batch with repeated ids, existing members and new files inserts only the new files in request order", async () => {
  const { postBatch, readStored, board } = await createCollections();

  const added = await postBatch("sfx", 1, { fileIds: [d, a, d, e, b], startPosition: 1 }).expect(201);
  expect(added.body.message).toContain("2");
  expect(await board("sfx", 1)).toEqual([`f${a}`, `f${d}`, `f${e}`, "m1", `f${b}`, "m2"]);
  const { fileRows } = await readStored(1);
  expect(fileRows.find(row => row.file_id === a)).toMatchObject({ position: 0, volume: 0.25, active: 1 });
  expect(fileRows.find(row => row.file_id === b)).toMatchObject({ position: 4, volume: 0.75, active: 1 });
  expect(await board("sfx", 4)).toEqual([`f${a}`, "m1"]);
});

test("all-duplicate single and batch adds succeed with 201 and leave existing rows untouched", async () => {
  const { postFile, postBatch, readStored, board } = await createCollections();
  const before = await readStored(1);

  await postFile("sfx", 1, { fileId: a }).expect(201);
  await postFile("sfx", 1, { fileId: b, position: 0 }).expect(201);
  const dupNoPos = await postBatch("sfx", 1, { fileIds: [b, a, b] }).expect(201);
  expect(dupNoPos.body.message).toContain("0");
  const dupWithPos = await postBatch("sfx", 1, { fileIds: [a, b], startPosition: 1 }).expect(201);
  expect(dupWithPos.body.message).toContain("0");

  expect(await readStored(1)).toEqual(before);
  expect(await board("sfx", 1)).toEqual([`f${a}`, "m1", `f${b}`, "m2"]);
});

test("concurrent file adds and macro placements on one board keep positions dense without losing items", async () => {
  const { agent, token, postFile, postBatch, readStored, board } = await createCollections();

  // Hold the first add right after its first query so a second file add overlaps it.
  let secondFileAdd: Promise<{ status: number }> | undefined;
  const getConnection = audioPool.getConnection.bind(audioPool);
  vi.spyOn(audioPool, "getConnection").mockImplementationOnce(async () => {
    const connection = await getConnection();
    const execute = connection.execute.bind(connection) as (sql: string, values?: never) => Promise<unknown>;
    connection.execute = (async (sql: string, values?: never) => {
      const result = await execute(sql, values);
      if (!secondFileAdd) {
        secondFileAdd = postFile("sfx", 2, { fileId: b }).then(({ status }) => ({ status }));
        await Promise.race([secondFileAdd, new Promise(resolve => setTimeout(resolve, 150))]);
      }
      return result;
    }) as typeof connection.execute;
    return connection;
  });
  await postFile("sfx", 2, { fileId: a }).expect(201);
  expect(await secondFileAdd).toEqual({ status: 201 });

  await Promise.all([
    postFile("sfx", 2, { fileId: c, position: 0 }).expect(201),
    postBatch("sfx", 2, { fileIds: [d, e] }).expect(201),
    postBatch("sfx", 2, { fileIds: [e, f], startPosition: 1 }).expect(201),
    postFile("sfx", 2, { fileId: g }).expect(201),
  ]);

  const { fileRows: board2Files, macroRows: board2Macros } = await readStored(2);
  expect(board2Macros).toEqual([]);
  expect(board2Files.map(row => row.position)).toEqual([0, 1, 2, 3, 4, 5, 6]);
  expect(board2Files.map(row => row.file_id).sort((x, y) => x - y)).toEqual([a, b, c, d, e, f, g].sort((x, y) => x - y));
  expect(await board("sfx", 2)).toEqual(board2Files.map(row => `f${row.file_id}`));

  // Interleave a file add with a macro placement on the mixed board.
  let macroAdd: Promise<{ status: number }> | undefined;
  vi.spyOn(audioPool, "getConnection").mockImplementationOnce(async () => {
    const connection = await getConnection();
    const execute = connection.execute.bind(connection) as (sql: string, values?: never) => Promise<unknown>;
    connection.execute = (async (sql: string, values?: never) => {
      const result = await execute(sql, values);
      if (!macroAdd) {
        macroAdd = asToken(agent.post("/api/audio/collections/sfx/1/macros"), token)
          .send({ macroId: 3 })
          .then(({ status }) => ({ status }));
        await Promise.race([macroAdd, new Promise(resolve => setTimeout(resolve, 150))]);
      }
      return result;
    }) as typeof connection.execute;
    return connection;
  });
  await postBatch("sfx", 1, { fileIds: [c, d] }).expect(201);
  expect(await macroAdd).toEqual({ status: 201 });

  const { fileRows, macroRows } = await readStored(1);
  const combined = [
    ...fileRows.map(row => ({ token: `f${row.file_id}`, position: row.position })),
    ...macroRows.map(row => ({ token: `m${row.macro_id}`, position: row.position })),
  ].sort((x, y) => x.position - y.position);
  expect(combined.map(item => item.position)).toEqual([0, 1, 2, 3, 4, 5, 6]);
  expect(combined.map(item => item.token).sort()).toEqual([`f${a}`, `f${b}`, `f${c}`, `f${d}`, "m1", "m2", "m3"].sort());
  expect(await board("sfx", 1)).toEqual(combined.map(item => item.token));
});

test("playlist and ambience follow the same insert rules and playlist reorder keeps working afterwards", async () => {
  const { agent, token, postFile, postBatch, readStored, board } = await createCollections();

  for (const [type, id] of [["playlist", 5], ["ambience", 6]] as const) {
    await postFile(type, id, { fileId: a }).expect(201);
    await audioPool.execute(
      "UPDATE collection_files SET volume = 0.5, active = 1 WHERE collection_id = ? AND file_id = ?",
      [id, a],
    );
    await postBatch(type, id, { fileIds: [b, a, b, c], startPosition: 0 }).expect(201);
    await postFile(type, id, { fileId: d, position: 50 }).expect(201);
    expect(await board(type, id)).toEqual([`f${b}`, `f${c}`, `f${a}`, `f${d}`]);
    const { fileRows } = await readStored(id);
    expect(fileRows.find(row => row.file_id === a)).toMatchObject({ position: 2, volume: 0.5, active: 1 });

    const beforeDup = await readStored(id);
    await postFile(type, id, { fileId: a, position: 0 }).expect(201);
    await postBatch(type, id, { fileIds: [d, a], startPosition: 1 }).expect(201);
    expect(await readStored(id)).toEqual(beforeDup);
  }

  await asToken(agent.put("/api/audio/collections/playlist/5/files/order"), token)
    .send({ fileIds: [d, b], beforeFileId: a })
    .expect(200);
  expect(await board("playlist", 5)).toEqual([`f${c}`, `f${b}`, `f${d}`, `f${a}`]);
  expect(await board("ambience", 6)).toEqual([`f${b}`, `f${c}`, `f${a}`, `f${d}`]);
  expect(await board("sfx", 4)).toEqual([`f${a}`, "m1"]);
});

test("malformed file adds are 400, missing targets are 404 without writes, and a DB failure rolls back with 500", async () => {
  const { postFile, postBatch, readStored, board } = await createCollections();
  const before = await readStored(1);

  for (const badId of [undefined, null, 0, -1, 1.5, "41"]) {
    await postFile("sfx", 1, { fileId: badId }).expect(400);
    await postBatch("sfx", 1, { fileIds: [c, badId] }).expect(400);
  }
  for (const badPos of [-1, 0.5, "1"]) {
    await postFile("sfx", 1, { fileId: c, position: badPos }).expect(400);
    await postBatch("sfx", 1, { fileIds: [c], startPosition: badPos }).expect(400);
  }
  await postBatch("sfx", 1, { fileIds: [] }).expect(400);
  await postFile("sfx", 1).expect(400);
  await postBatch("sfx", 1).expect(400);
  await postFile("sfx", "1x", { fileId: c }).expect(400);
  await postBatch("sfx", "1x", { fileIds: [c] }).expect(400);
  await postFile("invalid", 1, { fileId: c }).expect(400);
  await postBatch("invalid", 1, { fileIds: [c] }).expect(400);

  await postFile("sfx", 999, { fileId: c }).expect(404);
  await postBatch("sfx", 999, { fileIds: [c] }).expect(404);
  await postFile("playlist", 1, { fileId: c }).expect(404);
  await postBatch("playlist", 1, { fileIds: [c] }).expect(404);
  await postFile("sfx", 1, { fileId: 999 }).expect(404);
  await postBatch("sfx", 1, { fileIds: [c, 999], startPosition: 0 }).expect(404);
  expect(await readStored(1)).toEqual(before);

  vi.spyOn(console, "error").mockImplementation(() => {});
  const getConnection = audioPool.getConnection.bind(audioPool);
  vi.spyOn(audioPool, "getConnection").mockImplementationOnce(async () => {
    const connection = await getConnection();
    const execute = connection.execute.bind(connection) as (sql: string, values?: never) => Promise<unknown>;
    connection.execute = (async (sql: string, values?: never) => {
      if (sql.includes("INSERT INTO collection_files")) throw new Error("connection lost");
      return execute(sql, values);
    }) as typeof connection.execute;
    return connection;
  });
  await postBatch("sfx", 1, { fileIds: [c, d], startPosition: 0 }).expect(500);
  expect(await readStored(1)).toEqual(before);
  expect(await board("sfx", 1)).toEqual([`f${a}`, "m1", `f${b}`, "m2"]);
});
