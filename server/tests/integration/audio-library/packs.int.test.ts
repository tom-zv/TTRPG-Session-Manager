import mysql, { type RowDataPacket } from "mysql2/promise";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AudioPack, CreateAudioPack } from "shared/audio/packs.js";
import packModel from "../../../src/api/audio/packs/packModel.js";
import { dbConfig } from "../../../src/config/server-config.js";
import { audioPool, withTransaction } from "../../../src/db.js";
import { applyCreateScripts } from "../../../src/scripts/db/createScripts.js";
import { createGm } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";

const url = "/api/audio/packs";
const collections = "/api/audio/collections";
const agent = createHttpAgent();
let token: string;

// Role order differs from lock order.
const collectionIds = { playlist: 3, ambience: 1, sfx: 2 };
const input = { name: "Docks", collectionIds } satisfies CreateAudioPack;
const post = (body: object) => asToken(agent.post(url), token).send(body);
const save = async (name = input.name): Promise<AudioPack> => (await post({ name, collectionIds }).expect(201)).body;
const list = async (): Promise<AudioPack[]> => (await asToken(agent.get(url), token).expect(200)).body;
const detail = async (id: number): Promise<AudioPack> => (await asToken(agent.get(`${url}/${id}`), token).expect(200)).body;
const remove = (id: number) => asToken(agent.delete(`${url}/${id}`), token);

beforeEach(async () => {
  ({ token } = await createGm());
  await audioPool.execute(
    `INSERT INTO collections (id, name, type) VALUES
       (1, 'Waves', 'ambience'), (2, 'Market', 'sfx'), (3, 'Harbor', 'playlist')`,
  );
});

afterEach(() => { vi.restoreAllMocks(); });

test("GMs share packs by number, sorted by name then number, and removing one keeps every collection", async () => {
  const first = await save("  Docks  ");
  expect(first).toEqual({
    id: expect.any(Number), name: "Docks",
    slots: {
      playlist: { available: true, id: 3, name: "Harbor" },
      ambience: { available: true, id: 1, name: "Waves" },
      sfx: { available: true, id: 2, name: "Market" },
    },
  });
  const other = await save("Camp");
  const second = await save();
  expect(second.id).toBeGreaterThan(first.id);
  ({ token } = await createGm());
  expect(await list()).toEqual([other, first, second]);
  await remove(first.id).expect(204);
  await asToken(agent.get(`${url}/${first.id}`), token).expect(404);
  await remove(first.id).expect(404);
  expect(await list()).toEqual([other, second]);
  expect((await audioPool.execute("SELECT * FROM audio_pack_slots WHERE pack_id = ?", [first.id]))[0]).toEqual([]);
});

test("renames follow the link, deletion restores the original name and a new namesake never takes the slot", async () => {
  const pack = await save();
  await asToken(agent.put(`${collections}/playlist/3`), token).send({ name: "Wharf" }).expect(200);
  expect((await detail(pack.id)).slots.playlist).toEqual({ available: true, id: 3, name: "Wharf" });
  await asToken(agent.delete(`${collections}/playlist/3`), token).expect(200);
  await asToken(agent.post(`${collections}/playlist`), token).send({ name: "Harbor" }).expect(201);
  const missing = { available: false, savedName: "Harbor" };
  expect(await list()).toEqual([{ ...pack, slots: { ...pack.slots, playlist: missing } }]);
  await asToken(agent.delete(`${collections}/ambience/1`), token).expect(200);
  await asToken(agent.delete(`${collections}/sfx/2`), token).expect(200);
  expect((await detail(pack.id)).slots).toEqual({
    playlist: missing, ambience: { available: false, savedName: "Waves" }, sfx: { available: false, savedName: "Market" },
  });
  await remove(pack.id).expect(204);
});

test("reapplying the audio schema preserves legacy, mixed, incomplete and mistyped packs outside the API", async () => {
  const valid = await save();
  const mixed = await save();
  const partial = await save();
  const mismatched = await save();
  await audioPool.execute("INSERT INTO audio_packs (id, name) VALUES (100, 'Legacy')");
  await audioPool.execute("INSERT INTO audio_pack_collections (pack_id, collection_id) VALUES (100, 3), (?, 3)", [mixed.id]);
  await audioPool.execute("DELETE FROM audio_pack_slots WHERE pack_id = ? AND role = 'sfx'", [partial.id]);
  await audioPool.execute("UPDATE audio_pack_slots SET collection_id = 1 WHERE pack_id = ? AND role = 'sfx'", [mismatched.id]);

  const stored = async () => Promise.all(["audio_packs", "audio_pack_slots", "audio_pack_collections"].map(
    async table => (await audioPool.query("SELECT * FROM ?? ORDER BY 1, 2", [table]))[0],
  ));
  const before = await stored();
  const connection = await mysql.createConnection({ ...dbConfig, multipleStatements: true });
  try {
    await applyCreateScripts(connection, ["audio"]);
  } finally {
    await connection.end();
  }
  expect(await list()).toEqual([valid]);
  for (const id of [100, mixed.id, partial.id, mismatched.id]) {
    await asToken(agent.get(`${url}/${id}`), token).expect(404);
    await remove(id).expect(404);
  }
  expect(await stored()).toEqual(before);
});

test("invalid names and selections are refused before saving, while stale or mismatched targets conflict", async () => {
  for (const body of [
    {}, [], { ...input, name: "  " }, { ...input, name: 4 }, { ...input, name: "x".repeat(129) },
    { ...input, collectionIds: null }, { ...input, collectionIds: [3, 1, 2] },
    { ...input, collectionIds: { playlist: 3, ambience: 1 } },
    { ...input, collectionIds: { ...collectionIds, macro: 4 } },
    { ...input, collectionIds: { ...collectionIds, sfx: 1 } },
    ...["2", 0, -1, 1.5, 2_147_483_648, { id: 2, name: "Spoof" }].map(sfx =>
      ({ ...input, collectionIds: { ...collectionIds, sfx } })),
  ]) await post(body).expect(400);
  await post({ ...input, collectionIds: { ...collectionIds, playlist: 99 } }).expect(409);
  await post({ ...input, collectionIds: { ...collectionIds, playlist: 2, sfx: 3 } }).expect(409);
  expect((await audioPool.execute("SELECT * FROM audio_packs"))[0]).toEqual([]);
  const longest = "🌊".repeat(128);
  expect((await save(longest)).name).toBe(longest);
});

test("a slot write failure rolls back the new header", async () => {
  vi.spyOn(packModel, "insertSlots").mockRejectedValueOnce(new Error("slot write failed"));
  await post(input).expect(500);
  expect((await audioPool.execute("SELECT * FROM audio_packs"))[0]).toEqual([]);
});

function waitForCollectionWaiters(count: number) {
  return vi.waitFor(async () => {
    const [rows] = await audioPool.execute<RowDataPacket[]>(
      `SELECT DISTINCT w.REQUESTING_THREAD_ID FROM performance_schema.data_lock_waits w
       JOIN performance_schema.data_locks l ON l.ENGINE_LOCK_ID = w.REQUESTING_ENGINE_LOCK_ID
       WHERE l.OBJECT_SCHEMA = 'audio' AND l.OBJECT_NAME = 'collections'`,
    );
    expect(rows).toHaveLength(count);
  }, { timeout: 3000 });
}

test("a save waiting on the highest ID keeps its earlier targets until all slots commit", async () => {
  const requests = await withTransaction(audioPool, async blocker => {
    await blocker.execute("SELECT id FROM collections WHERE id = 3 FOR UPDATE");
    const saving = post(input).then(res => res.status);
    await waitForCollectionWaiters(1);
    const deleting = asToken(agent.delete(`${collections}/ambience/1`), token).then(res => res.status);
    await waitForCollectionWaiters(2);
    return [saving, deleting];
  });
  expect(await Promise.all(requests)).toEqual([201, 200]);
  expect((await list())[0].slots.ambience).toEqual({ available: false, savedName: "Waves" });
});

test("a collection deletion already in progress wins over a stale save without leaving a header", async () => {
  const [saving] = await withTransaction(audioPool, async blocker => {
    await blocker.execute("DELETE FROM collections WHERE id = 3");
    const request = post(input).then(res => res.status);
    await waitForCollectionWaiters(1);
    return [request];
  });
  expect(await saving).toBe(409);
  expect((await audioPool.execute("SELECT * FROM audio_packs"))[0]).toEqual([]);
});

test("a missing slot table fails pack reads visibly while ordinary decks still load", async () => {
  await audioPool.query("RENAME TABLE audio_pack_slots TO unavailable_slots");
  try {
    await asToken(agent.get(url), token).expect(500);
    const response = await asToken(agent.get(`${collections}/sfx`), token).expect(200);
    expect(response.body).toMatchObject([{ id: 2, name: "Market" }]);
  } finally {
    await audioPool.query("RENAME TABLE unavailable_slots TO audio_pack_slots");
  }
});
