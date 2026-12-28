import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AudioCollectionDTO } from "shared/DTO/audio/collections.js";
import collectionModel from "../../../src/api/audio/collections/collectionModel.js";
import { FOLDERS } from "../../../src/api/audio/folders/constants.js";
import { audioPool } from "../../../src/db.js";
import { createGm } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";

const collections = "/api/audio/collections";
const agent = createHttpAgent();
let token: string;

const get = async <T>(url: string): Promise<T> => (await asToken(agent.get(url), token).expect(200)).body;
const list = async (type: string) =>
  get<AudioCollectionDTO[]>(`${collections}/${type}?includeFiles=true`);
const detail = async (type: string, id: number) =>
  get<AudioCollectionDTO>(`${collections}/${type}/${id}?includeFiles=true`);

// Ids, names and positions disagree on purpose, so an answer in id order fails.
// Macro 5 shares its id with file 5 and sits in two decks.
beforeEach(async () => {
  ({ token } = await createGm());
  await audioPool.execute(
    `INSERT INTO files (id, name, icon, audio_type, duration, url, rel_path, folder_id) VALUES
       (5, 'Door', 'door', 'sfx', 3, 'https://example.test/door', 'audio/sfx/door.mp3', ${FOLDERS.SFX}),
       (6, 'Bell', NULL, 'sfx', NULL, NULL, NULL, ${FOLDERS.SFX}),
       (7, 'Rain', NULL, 'ambience', 60, NULL, 'audio/ambience/rain.mp3', ${FOLDERS.AMBIENCE}),
       (8, 'March', NULL, 'music', 90, NULL, 'audio/music/march.mp3', ${FOLDERS.MUSIC})`,
  );
  await audioPool.execute(
    `INSERT INTO collections (id, name, description, type, image_url) VALUES
       (1, 'Tavern', NULL, 'playlist', NULL), (2, 'Battle', 'Loud', 'playlist', '/images/battle.png'),
       (3, 'Forest', NULL, 'ambience', NULL), (4, 'Cave', NULL, 'ambience', NULL),
       (5, 'Traps', NULL, 'sfx', NULL), (6, 'Magic', NULL, 'sfx', NULL), (7, 'Silence', NULL, 'sfx', NULL)`,
  );
  await audioPool.execute(
    `INSERT INTO collection_files (collection_id, file_id, position, volume, active) VALUES
       (1, 8, 0, 1, 0), (2, 5, 2, 1, 0), (2, 7, 1, 0.5, 0), (2, 8, 0, 1, 1),
       (3, 6, 1, 0.25, 0), (3, 7, 0, 1, 1), (5, 5, 2, 0.5, 0), (5, 6, 0, 1, 0), (6, 5, 1, 1, 0)`,
  );
  await audioPool.execute(
    `INSERT INTO sfx_macros (id, name, icon, description, volume) VALUES
       (5, 'Ambush', 'swords', 'From behind', 0.5), (9, 'Unfinished', NULL, NULL, 1)`,
  );
  await audioPool.execute(
    "INSERT INTO sfx_macro_files (macro_id, file_id, delay, volume) VALUES (5, 5, 1500, 0.75), (5, 6, 0, 1)",
  );
  await audioPool.execute(
    "INSERT INTO collection_sfx_macros (collection_id, macro_id, position) VALUES (5, 5, 1), (5, 9, 3), (6, 5, 0)",
  );
});

afterEach(() => { vi.restoreAllMocks(); });

const summary = (all: AudioCollectionDTO[]) => all.map(({ id, itemCount, items }) => ({
  id, itemCount, items: items?.map(item => [item.type, item.id, item.position]),
}));

test("every playlist and ambience arrives by name with its own tracks in position order", async () => {
  expect(summary(await list("playlist"))).toEqual([
    { id: 2, itemCount: 3, items: [["audio", 8, 0], ["audio", 7, 1], ["audio", 5, 2]] },
    { id: 1, itemCount: 1, items: [["audio", 8, 0]] },
  ]);
  expect(summary(await list("ambience"))).toEqual([
    { id: 4, itemCount: 0, items: [] },
    { id: 3, itemCount: 2, items: [["audio", 7, 0], ["audio", 6, 1]] },
  ]);
});

test("every soundboard arrives with its files and macros merged by position", async () => {
  expect(summary(await list("sfx"))).toEqual([
    { id: 6, itemCount: 2, items: [["macro", 5, 0], ["audio", 5, 1]] },
    { id: 7, itemCount: 0, items: [] },
    { id: 5, itemCount: 4, items: [["audio", 6, 0], ["macro", 5, 1], ["audio", 5, 2], ["macro", 9, 3]] },
  ]);
});

test("a listed collection and its items carry their details and the settings of that membership", async () => {
  const [battle] = await list("playlist");
  expect(battle).toEqual({
    id: 2, type: "collection", name: "Battle", audioType: "playlist", description: "Loud",
    imageUrl: "/images/battle.png", itemCount: 3, createdAt: expect.any(String), items: expect.any(Array),
  });
  expect(battle.items?.[1]).toEqual({
    type: "audio", id: 7, name: "Rain", path: "audio/ambience/rain.mp3", folderId: FOLDERS.AMBIENCE,
    addedAt: expect.any(String), audioType: "ambience", duration: 60, position: 1, volume: 0.5, active: 0,
  });

  const traps = (await list("sfx"))[2];
  expect(traps.items?.[2]).toEqual({
    itemType: "file", type: "audio", id: 5, name: "Door", icon: "door", url: "https://example.test/door",
    path: "audio/sfx/door.mp3", folderId: FOLDERS.SFX, addedAt: expect.any(String), audioType: "sfx",
    duration: 3, position: 2, volume: 0.5, active: 0,
  });
  expect(traps.items?.[1]).toEqual({
    itemType: "macro", type: "macro", id: 5, name: "Ambush", icon: "swords", description: "From behind",
    audioType: "sfx", volume: 0.5, duration: 4.5, position: 1, itemCount: 2, createdAt: expect.any(String),
    items: [
      { type: "audio", id: 6, name: "Bell", folderId: FOLDERS.SFX, addedAt: expect.any(String), audioType: "sfx",
        duration: 0, delay: 0, volume: 1 },
      { type: "audio", id: 5, name: "Door", icon: "door", url: "https://example.test/door", path: "audio/sfx/door.mp3",
        folderId: FOLDERS.SFX, addedAt: expect.any(String), audioType: "sfx", duration: 3, delay: 1500, volume: 0.75 },
    ],
  });
  expect(traps.items?.[3]).toMatchObject({ type: "macro", id: 9, itemCount: 0, items: [], duration: 0 });
});

test("one collection read alone has the same items as in the list", async () => {
  for (const type of ["playlist", "ambience", "sfx"]) {
    for (const listed of await list(type)) {
      expect(await detail(type, listed.id)).toEqual(listed);
    }
  }
});

test("a soundboard gives a macro's sounds in the order they play", async () => {
  const deck = await get<AudioCollectionDTO>(`${collections}/sfx/6?includeFiles=true`);
  const ambush = deck.items?.find(item => item.type === "macro");
  expect(ambush?.items).toMatchObject([{ id: 6, delay: 0 }, { id: 5, delay: 1500 }]);
});

/** Calls `after` once each prepared query is done, on the pool or on a connection taken from it. */
function afterEachQuery(after: (sql: string) => Promise<void> | void) {
  const watch = (db: Pick<typeof audioPool, "execute">) => {
    const execute = db.execute.bind(db) as (sql: string, values?: never) => Promise<unknown>;
    vi.spyOn(db, "execute").mockImplementation((async (sql: string, values?: never) => {
      const result = await execute(sql, values);
      await after(sql);
      return result;
    }) as unknown as typeof db.execute);
  };
  const getConnection = audioPool.getConnection.bind(audioPool);
  vi.spyOn(audioPool, "getConnection").mockImplementation(async () => {
    const connection = await getConnection();
    watch(connection);
    return connection;
  });
  watch(audioPool);
}

test("listing collections with their files takes no more queries when there are more of them", async () => {
  let queries = 0;
  afterEachQuery(() => { queries += 1; });
  const cost = async (type: string) => {
    queries = 0;
    const { length } = await list(type);
    return { collections: length, queries };
  };
  expect([await cost("playlist"), await cost("sfx")]).toEqual([{ collections: 2, queries: 2 }, { collections: 3, queries: 3 }]);
  await audioPool.query("INSERT INTO collections (id, name, type) VALUES (11, 'A', 'playlist'), (12, 'B', 'playlist'), (13, 'C', 'sfx'), (14, 'D', 'sfx')");
  await audioPool.query("INSERT INTO collection_sfx_macros (collection_id, macro_id, position) VALUES (13, 5, 0), (13, 9, 1), (14, 5, 0)");
  expect([await cost("playlist"), await cost("sfx")]).toEqual([{ collections: 4, queries: 2 }, { collections: 5, queries: 3 }]);
  queries = 0;
  await detail("sfx", 5);
  expect(queries).toBe(3);
});

test("a soundboard changed while it is read arrives as it was before the change", async () => {
  const before = { list: await list("sfx"), detail: await detail("sfx", 5) };
  // Macro 9 leaves its place at the end for the front, which moves every other item.
  let changed = false;
  afterEachQuery(async sql => {
    if (changed || !sql.includes("JOIN collection_files")) return;
    changed = true;
    await audioPool.query("UPDATE collection_files SET position = position + 1 WHERE collection_id = 5");
    await audioPool.query("UPDATE collection_sfx_macros SET position = (position + 1) % 4 WHERE collection_id = 5");
  });
  expect(await detail("sfx", 5)).toEqual(before.detail);
  expect(changed).toBe(true);

  const moved = await list("sfx");
  expect(moved).not.toEqual(before.list);
  changed = false;
  expect(await list("sfx")).toEqual(moved);
  expect(changed).toBe(true);
});

test("malformed IDs cannot delete the collection or track with the same numeric prefix", async () => {
  const playlist = await detail("playlist", 1);
  await asToken(agent.delete(collections + "/playlist/1/files/8x"), token).expect(400);
  await asToken(agent.delete(collections + "/playlist/1x"), token).expect(400);
  expect(await detail("playlist", 1)).toEqual(playlist);
});

test("a refused collection request is not logged and an unexpected failure is logged once", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const ask = (method: "get" | "post" | "put" | "delete", url: string, status: number, body?: object) =>
    asToken(agent[method](`${collections}/${url}`), token).send(body).expect(status);

  await ask("get", "playlist/99", 404);
  await ask("get", "sfx/99?includeFiles=true", 404);
  await ask("put", "playlist/99", 404, { name: "Gone" });
  await ask("delete", "playlist/99", 404);
  await ask("delete", "playlist/1/files/5", 404);
  await ask("put", "playlist/1/files/5", 404, { volume: 0.5 });
  await ask("post", "sfx/5/macros", 404, { macroId: 99 });
  await ask("post", "sfx/5/macros", 400, { macroId: 5 });
  await ask("post", "sfx/99/macros/batch", 404, { macroIds: [5] });
  await ask("delete", "sfx/6/macros/9", 404);
  expect(log).not.toHaveBeenCalled();

  const failure = new Error("database gone");
  vi.spyOn(collectionModel, "getCollectionById").mockRejectedValueOnce(failure);
  const answer = await ask("get", "playlist/1?includeFiles=true", 500);
  expect(answer.body).toEqual({ message: "Internal server error" });
  expect(log.mock.calls).toEqual([[failure]]);
});
