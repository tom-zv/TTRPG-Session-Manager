import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AudioCollectionDTO, AudioMacroDTO, MacroWrite } from "shared/DTO/audio/collections.js";
import { FOLDERS } from "../../../src/api/audio/folders/constants.js";
import macroModel from "../../../src/api/audio/macros/macroModel.js";
import { audioPool } from "../../../src/db.js";
import { createGm } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";

const url = "/api/audio/macro";
const agent = createHttpAgent();
let token: string;

const get = async <T>(path: string): Promise<T> => (await asToken(agent.get(path), token).expect(200)).body;
const list = () => get<AudioMacroDTO[]>(`${url}?includeFiles=true`);
const detail = (id: number) => get<AudioMacroDTO>(`${url}/${id}?includeFiles=true`);
const create = async (body: unknown, status = 201) =>
  (await asToken(agent.post(url), token).send(body as object).expect(status)).body;
const update = async (id: number | string, body: unknown, status = 200) =>
  (await asToken(agent.put(`${url}/${id}`), token).send(body as object).expect(status)).body;
const layers = (macro: AudioMacroDTO) =>
  macro.items?.map(({ id, delay, volume }) => ({ fileId: id, delay, volume }));

const ambush = {
  name: "Ambush", description: "From behind", icon: "GiDrum", volume: 0,
  items: [{ fileId: 5, delay: 1500, volume: 0 }, { fileId: 7, delay: 0, volume: 0.5 }, { fileId: 6, delay: 0, volume: 1 }],
} satisfies MacroWrite;
const ambushInPlayOrder = [ambush.items[2], ambush.items[1], ambush.items[0]];

beforeEach(async () => {
  ({ token } = await createGm());
  await audioPool.execute(
    `INSERT INTO files (id, name, icon, audio_type, duration, url, rel_path, folder_id) VALUES
       (5, 'Door', 'door', 'sfx', 3, 'https://example.test/door', 'audio/sfx/door.mp3', ${FOLDERS.SFX}),
       (6, 'Bell', NULL, 'sfx', NULL, NULL, 'audio/sfx/bell.mp3', ${FOLDERS.SFX}),
       (7, 'Growl', NULL, 'sfx', 2, NULL, 'audio/sfx/growl.mp3', ${FOLDERS.SFX})`,
  );
});

afterEach(() => { vi.restoreAllMocks(); });

test("a silent macro reads the same after creation, alone, in the list and on every soundboard", async () => {
  const created: AudioMacroDTO = await create(ambush);
  expect(created).toEqual({
    id: expect.any(Number), type: "macro", audioType: "sfx", name: "Ambush", description: "From behind",
    icon: "GiDrum", volume: 0, duration: 4.5, itemCount: 3, createdAt: expect.any(String),
    items: [
      expect.objectContaining({ id: 6, path: "audio/sfx/bell.mp3", duration: 0, delay: 0, volume: 1 }),
      expect.objectContaining({ id: 7, path: "audio/sfx/growl.mp3", duration: 2, delay: 0, volume: 0.5 }),
      expect.objectContaining({ id: 5, path: "audio/sfx/door.mp3", icon: "door", duration: 3, delay: 1500, volume: 0 }),
    ],
  });
  expect(await detail(created.id)).toEqual(created);
  expect(await list()).toEqual([created]);

  await audioPool.execute("INSERT INTO collections (id, name, type) VALUES (1, 'Traps', 'sfx'), (2, 'Woods', 'sfx')");
  await audioPool.execute(
    "INSERT INTO collection_sfx_macros (collection_id, macro_id, position) VALUES (1, ?, 0), (2, ?, 0)",
    [created.id, created.id],
  );
  const placed = { ...created, itemType: "macro", position: 0 };
  const boards = await get<AudioCollectionDTO[]>("/api/audio/collections/sfx?includeFiles=true");
  expect(boards.map(board => board.items)).toEqual([[placed], [placed]]);
  expect(await get("/api/audio/collections/sfx/2?includeFiles=true")).toEqual(boards[1]);
});

test("a macro read without its files still gives its volume, sound count and duration", async () => {
  const macro: AudioMacroDTO = await create(ambush);
  delete macro.items;
  expect(await get(`${url}/${macro.id}`)).toEqual(macro);
  expect(await get(url)).toEqual([macro]);
});

test("a mix of many sounds is saved and read in full, also on a soundboard", async () => {
  const items = Array.from({ length: 150 }, (_, index) => ({ fileId: 100 + index, delay: index * 250, volume: 0.25 }));
  await audioPool.query(
    "INSERT INTO files (id, name, audio_type, duration, rel_path, folder_id) VALUES ?",
    [items.map(({ fileId }) => [
      fileId, `Layer "${fileId}", é`, "sfx", 1, `audio/sfx/${"deep/".repeat(20)}${fileId}.mp3`, FOLDERS.SFX,
    ])],
  );
  const macro: AudioMacroDTO = await create({ name: "Storm", items });
  expect(layers(macro)).toEqual(items);
  expect(macro).toMatchObject({ itemCount: 150, duration: 38.25 });

  await audioPool.execute("INSERT INTO collections (id, name, type) VALUES (1, 'Weather', 'sfx')");
  await audioPool.execute("INSERT INTO collection_sfx_macros (collection_id, macro_id, position) VALUES (1, ?, 0)", [macro.id]);
  const board = await get<AudioCollectionDTO>("/api/audio/collections/sfx/1?includeFiles=true");
  expect(board.items).toEqual([{ ...macro, itemType: "macro", position: 0 }]);
});

test("listing macros with their files takes no more queries when there are more of them", async () => {
  await create(ambush);
  const queries = vi.spyOn(audioPool, "execute");
  const cost = async () => {
    queries.mockClear();
    const { length } = await list();
    return { macros: length, queries: queries.mock.calls.length };
  };
  const before = await cost();
  await create({ ...ambush, name: "Second" });
  await create({ name: "Empty" });
  expect(await cost()).toEqual({ macros: 3, queries: before.queries });
});

test("a failed read of the macros is an error, not macros without sounds", async () => {
  await create(ambush);
  vi.spyOn(console, "error").mockImplementation(() => {});
  const execute = audioPool.execute.bind(audioPool);
  vi.spyOn(audioPool, "execute").mockImplementation(((sql: string, values: never) =>
    sql.includes("sfx_macro_files") ? Promise.reject(new Error("database gone")) : execute(sql, values)
  ) as typeof audioPool.execute);
  const answer = await asToken(agent.get(`${url}?includeFiles=true`), token);
  expect(answer.status).toBe(500);
});

test("an edit changes only the fields it names", async () => {
  const created: AudioMacroDTO = await create(ambush);
  const { id } = created;

  expect(await update(id, { volume: 0.5 })).toEqual({ ...created, volume: 0.5 });
  expect(await update(id, { name: "  Trap  ", description: null, icon: null })).toEqual({
    ...created, volume: 0.5, name: "Trap", description: undefined, icon: undefined,
  });

  const items = [{ fileId: 7, delay: 2_147_483_647, volume: 1 }];
  const mixed: AudioMacroDTO = await update(id, { items });
  expect(mixed).toMatchObject({ name: "Trap", volume: 0.5, itemCount: 1 });
  expect(layers(mixed)).toEqual(items);
  expect(await detail(id)).toEqual(mixed);

  expect(await update(id, { items: [] })).toMatchObject({ name: "Trap", itemCount: 0, duration: 0, items: [] });
});

test("saving a macro as it already is succeeds", async () => {
  const created: AudioMacroDTO = await create(ambush);
  expect(await update(created.id, ambush)).toEqual(created);
  expect(await update(created.id, { name: "Ambush" })).toEqual(created);
});

test("a mix that names a missing file changes nothing and creates nothing", async () => {
  const created: AudioMacroDTO = await create(ambush);
  const items = [{ fileId: 6, delay: 10, volume: 1 }, { fileId: 99, delay: 0, volume: 1 }];
  await update(created.id, { name: "Broken", volume: 1, items }, 400);
  await create({ name: "Orphan", items }, 400);
  expect(await list()).toEqual([created]);
});

test("a save that fails after the old sounds are removed keeps them", async () => {
  const created: AudioMacroDTO = await create(ambush);
  vi.spyOn(console, "error").mockImplementation(() => {});
  const replace = macroModel.replaceMacroFiles;
  vi.spyOn(macroModel, "replaceMacroFiles").mockImplementation(async (db, id) => {
    await replace(db, id, []);
    throw new Error("connection lost");
  });
  await update(created.id, { name: "Broken", items: [] }, 500);
  await create({ name: "Orphan", items: ambush.items }, 500);
  expect(await list()).toEqual([created]);
  expect(layers(created)).toEqual(ambushInPlayOrder);
});

test("an invalid macro is refused before anything is written", async () => {
  const created: AudioMacroDTO = await create(ambush);
  const layer = { fileId: 6, delay: 0, volume: 1 };
  const invalid: object[] = [
    { name: "" }, { name: "   " }, { name: 7 }, { name: null }, { name: "x".repeat(65) },
    { description: 7 }, { description: "é".repeat(33_000) }, { icon: "no-such-icon" },
    { volume: null }, { volume: "0.5" }, { volume: -0.1 }, { volume: 1.1 },
    { items: null }, { items: {} }, { items: [null] }, { items: [6] }, { items: [layer, layer] },
    ...[{ fileId: "6" }, { fileId: 0 }, { fileId: 1.5 }, { delay: -1 }, { delay: 0.5 }, { delay: 2_147_483_648 },
      { delay: undefined }, { volume: undefined }, { volume: 2 }].map(change => ({ items: [{ ...layer, ...change }] })),
  ];
  for (const body of invalid) {
    await update(created.id, body, 400);
    await create({ name: "New", ...body }, 400);
  }
  await create({ items: [layer] }, 400);
  await create([], 400);
  await update(created.id, {}, 400);
  await update("abc", { name: "New" }, 400);
  await update(created.id + 1, { name: "New", items: [layer] }, 404);
  expect(await list()).toEqual([created]);

  expect(await create({ name: "🗡".repeat(64) })).toMatchObject({ volume: 1, itemCount: 0, items: [] });
});

test("sounds can still be added, changed and removed one at a time", async () => {
  const { id }: AudioMacroDTO = await create({ name: "Brawl" });
  const files = `${url}/${id}/files`;
  await asToken(agent.post(files), token).send({ fileId: 5, delay: 200 }).expect(201);
  await asToken(agent.post(`${files}/batch`), token).send({ fileIds: [5, 6, 7] }).expect(201);
  await asToken(agent.put(`${files}/6`), token).send({ volume: 0, delay: 100 }).expect(200);
  await asToken(agent.delete(`${files}/7`), token).expect(200);
  expect(layers(await detail(id))).toEqual([
    { fileId: 6, delay: 100, volume: 0 }, { fileId: 5, delay: 200, volume: 1 },
  ]);
});

/** The soundboard's items in order; a macro is `m<id>` and a file `f<id>`. Fails unless positions are 0, 1, 2… */
async function board(id: number) {
  const { items = [] } = await get<AudioCollectionDTO>(`/api/audio/collections/sfx/${id}?includeFiles=true`);
  expect(items.map(item => item.position)).toEqual(items.map((_, index) => index));
  return items.map(item => `${item.type === "macro" ? "m" : "f"}${item.id}`);
}
const place = (id: number, body: object, status = 201) =>
  asToken(agent.post(`/api/audio/collections/sfx/${id}/macros`), token).send(body).expect(status);
const placeAll = (id: number, body: object, status = 201) =>
  asToken(agent.post(`/api/audio/collections/sfx/${id}/macros/batch`), token).send(body).expect(status);

async function soundboards() {
  await audioPool.execute("INSERT INTO sfx_macros (id, name) VALUES (1, 'A'), (2, 'B'), (3, 'C'), (5, 'D')");
  await audioPool.execute(
    "INSERT INTO collections (id, name, type) VALUES (1, 'Mixed', 'sfx'), (2, 'Macros', 'sfx'), (3, 'Other', 'sfx'), (4, 'Empty', 'sfx'), (5, 'Songs', 'playlist')",
  );
  await audioPool.execute(
    "INSERT INTO collection_files (collection_id, file_id, position) VALUES (1, 5, 0), (1, 6, 2), (1, 7, 4), (3, 5, 0)",
  );
  await audioPool.execute(
    "INSERT INTO collection_sfx_macros (collection_id, macro_id, position) VALUES (1, 1, 1), (1, 2, 3), (2, 1, 0), (2, 3, 1), (3, 2, 1)",
  );
}

test("deleting a macro closes its gap on every soundboard, across files and macros", async () => {
  await soundboards();
  const remove = (id: number | string) => asToken(agent.delete(`${url}/${id}`), token);
  await remove(1).expect(200);
  expect([await board(1), await board(2), await board(3)]).toEqual([["f5", "f6", "m2", "f7"], ["m3"], ["f5", "m2"]]);
  await remove(1).expect(404);
  await remove("2x").expect(400);
});

test("a macro deletion that fails keeps the macro and its places", async () => {
  await soundboards();
  vi.spyOn(console, "error").mockImplementation(() => {});
  const remove = macroModel.deleteMacro;
  vi.spyOn(macroModel, "deleteMacro").mockImplementationOnce(async (db, id) => {
    await remove(db, id);
    throw new Error("connection lost");
  });
  await asToken(agent.delete(`${url}/1`), token).expect(500);
  expect([await board(1), await board(2)]).toEqual([["f5", "m1", "f6", "m2", "f7"], ["m1", "m3"]]);
});

test("macros take the first place of an empty soundboard and a chosen or the last place of a filled one", async () => {
  await soundboards();
  await place(4, { macroId: 1 });
  await place(4, { macroId: 2, position: null });
  await place(4, { macroId: 3, position: 0 });
  expect(await board(4)).toEqual(["m3", "m1", "m2"]);

  await placeAll(1, { macroIds: [5, 3], startPosition: 2 });
  expect(await board(1)).toEqual(["f5", "m1", "m5", "m3", "f6", "m2", "f7"]);
  await place(3, { macroId: 1, position: 2_147_483_647 });
  await placeAll(3, { macroIds: [5, 3] });
  expect(await board(3)).toEqual(["f5", "m2", "m1", "m5", "m3"]);
});

test("repeated macros and macros already on the soundboard leave no gap", async () => {
  await soundboards();
  await placeAll(1, { macroIds: [3, 3, 1], startPosition: 3 });
  expect(await board(1)).toEqual(["f5", "f6", "m3", "m1", "m2", "f7"]);
  await placeAll(1, { macroIds: [1, 1] });
  expect(await board(1)).toEqual(["f5", "f6", "m3", "m2", "f7", "m1"]);
  await place(1, { macroId: 2, position: 0 }, 400);
  expect(await board(1)).toEqual(["f5", "f6", "m3", "m2", "f7", "m1"]);
});

test("a refused placement leaves the soundboard as it was", async () => {
  await soundboards();
  for (const macroId of [undefined, null, 0, -1, 1.5, "3"]) {
    await place(1, { macroId }, 400);
    await placeAll(1, { macroIds: [3, macroId] }, 400);
  }
  for (const position of [-1, 0.5, "1"]) {
    await place(1, { macroId: 3, position }, 400);
    await placeAll(1, { macroIds: [3], startPosition: position }, 400);
  }
  await placeAll(1, { macroIds: [] }, 400);
  await place(1, { macroId: 99, position: 0 }, 404);
  await placeAll(1, { macroIds: [3, 99], startPosition: 0 }, 404);
  await place(5, { macroId: 3 }, 404);
  await placeAll(99, { macroIds: [3] }, 404);
  expect(await board(1)).toEqual(["f5", "m1", "f6", "m2", "f7"]);
});

test("removing a macro from one soundboard repairs the gaps older removals left and spares the others", async () => {
  await soundboards();
  // Stored with a gap at the front and a file and a macro on one position.
  await audioPool.execute("UPDATE collection_files SET position = CASE file_id WHEN 5 THEN 1 WHEN 6 THEN 2 ELSE 7 END WHERE collection_id = 1");
  await audioPool.execute("UPDATE collection_sfx_macros SET position = CASE macro_id WHEN 1 THEN 2 ELSE 4 END WHERE collection_id = 1");
  const remove = (collectionId: number | string, macroId: number | string) =>
    asToken(agent.delete(`/api/audio/collections/sfx/${collectionId}/macros/${macroId}`), token);
  await remove(1, 1).expect(200);
  expect([await board(1), await board(2)]).toEqual([["f5", "f6", "m2", "f7"], ["m1", "m3"]]);

  await remove(1, 1).expect(404);
  await remove(1, 99).expect(404);
  await remove(5, 2).expect(404);
  await remove("1x", 2).expect(400);
  await remove(1, "2x").expect(400);
  expect(await board(1)).toEqual(["f5", "f6", "m2", "f7"]);
});

test("macros removed from a soundboard at the same time leave it without gaps", async () => {
  await soundboards();
  await placeAll(1, { macroIds: [3, 5], startPosition: 1 });
  await Promise.all([1, 2, 3, 5].map(macroId =>
    asToken(agent.delete(`/api/audio/collections/sfx/1/macros/${macroId}`), token).expect(200)));
  expect(await board(1)).toEqual(["f5", "f6", "f7"]);
});

test("a macro removed while a file is being removed leaves the soundboard without gaps or shared places", async () => {
  await soundboards();
  const remove = (path: string) => asToken(agent.delete(`/api/audio/collections/${path}`), token);

  // The macro's removal starts after the first query of the file's: it finishes there, or waits for the file's.
  let macroRemoval: Promise<{ status: number }> | undefined;
  const getConnection = audioPool.getConnection.bind(audioPool);
  vi.spyOn(audioPool, "getConnection").mockImplementationOnce(async () => {
    const connection = await getConnection();
    const execute = connection.execute.bind(connection) as (sql: string, values?: never) => Promise<unknown>;
    connection.execute = (async (sql: string, values?: never) => {
      const result = await execute(sql, values);
      if (!macroRemoval) {
        macroRemoval = remove("sfx/1/macros/1").then(({ status }) => ({ status }));
        await Promise.race([macroRemoval, new Promise(resolve => setTimeout(resolve, 300))]);
      }
      return result;
    }) as typeof connection.execute;
    return connection;
  });
  await remove("sfx/1/files/6").expect(200);
  expect(await macroRemoval).toEqual({ status: 200 });
  expect(await board(1)).toEqual(["f5", "m2", "f7"]);
});

test("a file is not removed through the address of another type of collection", async () => {
  await soundboards();
  await asToken(agent.delete("/api/audio/collections/playlist/1/files/6"), token).expect(404);
  expect(await board(1)).toEqual(["f5", "m1", "f6", "m2", "f7"]);
});

test("adding sounds a macro already has keeps their delay and volume", async () => {
  const macro: AudioMacroDTO = await create({ ...ambush, items: [{ fileId: 5, delay: 1500, volume: 0 }] });
  const files = `${url}/${macro.id}/files`;
  await asToken(agent.post(files), token).send({ fileId: 5, delay: 10 }).expect(201);
  await asToken(agent.post(`${files}/batch`), token).send({ fileIds: [5, 6, 6] }).expect(201);
  await asToken(agent.post(files), token).send({ fileId: 7 }).expect(201);
  expect(layers(await detail(macro.id))).toEqual([
    { fileId: 6, delay: 0, volume: 1 }, { fileId: 7, delay: 0, volume: 1 }, { fileId: 5, delay: 1500, volume: 0 },
  ]);
  await asToken(agent.put(`${files}/5`), token).send({ volume: 0.5 }).expect(200);
  await asToken(agent.put(`${files}/5`), token).send({ volume: 0.5 }).expect(200);
  expect(layers(await detail(macro.id))?.[2]).toEqual({ fileId: 5, delay: 1500, volume: 0.5 });
});

test("a refused change of one sound leaves the macro as it was", async () => {
  const macro: AudioMacroDTO = await create({ ...ambush, items: [ambush.items[0]] });
  const files = `${url}/${macro.id}/files`;
  const send = (method: "post" | "put" | "delete", path: string, status: number, body?: object) =>
    asToken(agent[method](path), token).send(body).expect(status);

  for (const delay of [-1, 0.5, 2_147_483_648, "10", null]) {
    await send("post", files, 400, { fileId: 6, delay });
    await send("put", `${files}/5`, 400, { delay, volume: 1 });
  }
  for (const volume of [-0.1, 1.1, "1", null]) await send("put", `${files}/5`, 400, { volume });
  for (const fileId of [undefined, 0, 1.5, "6"]) {
    await send("post", files, 400, { fileId });
    await send("post", `${files}/batch`, 400, { fileIds: [6, fileId] });
  }
  await send("post", `${files}/batch`, 400, { fileIds: [] });
  await send("put", `${files}/5`, 400, {});
  // Without a body.
  await send("post", files, 400);
  await send("post", `${files}/batch`, 400);
  await send("put", `${files}/5`, 400);

  await send("delete", `${files}/5x`, 400);
  await send("delete", `${url}/${macro.id}x/files/5`, 400);
  await send("put", `${files}/5x`, 400, { volume: 1 });

  await send("post", files, 404, { fileId: 99 });
  await send("post", `${files}/batch`, 404, { fileIds: [6, 99] });
  await send("post", `${url}/${macro.id + 1}/files`, 404, { fileId: 6 });
  await send("put", `${files}/6`, 404, { volume: 1 });
  await send("delete", `${files}/6`, 404);
  expect(await list()).toEqual([macro]);
});
