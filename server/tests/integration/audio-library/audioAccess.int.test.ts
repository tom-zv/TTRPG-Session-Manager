import { expect, test } from "vitest";
import { audioPool } from "../../../src/db.js";
import { AudioEventTypes } from "shared/sockets/audio/events.js";
import { emitAudioDownloadMetadata } from "../../../src/socket/namespaces/download/audio.js";
import { createGm, createPlayer } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";
import { startSocketServer, waitForEvent } from "../../support/socket.js";

// One read and one write per sub-router. A write that got through would change a row.
const routes = [
  { name: "files", read: "/api/audio/files", write: "post", writeUrl: "/api/audio/files/scan" },
  { name: "folders", read: "/api/audio/folders", write: "post", writeUrl: "/api/audio/folders" },
  { name: "collections", read: "/api/audio/collections/playlist", write: "post", writeUrl: "/api/audio/collections/playlist" },
  { name: "pack list", read: "/api/audio/packs", write: "post", writeUrl: "/api/audio/packs" },
  { name: "macro", read: "/api/audio/macro", write: "post", writeUrl: "/api/audio/macro" },
] as const;

async function countRows() {
  const [rows] = await audioPool.query(
    `SELECT (SELECT COUNT(*) FROM folders) AS folders, (SELECT COUNT(*) FROM files) AS files,
            (SELECT COUNT(*) FROM collections) AS collections, (SELECT COUNT(*) FROM sfx_macros) AS macros,
            (SELECT COUNT(*) FROM audio_packs) AS packs`,
  );
  return JSON.stringify(rows);
}

test("a player is refused on a read and a write of every audio sub-router, and no row changes", async () => {
  const agent = createHttpAgent();
  const { token } = await createPlayer();
  const before = await countRows();
  for (const route of routes) {
    await asToken(agent.get(route.read), token).expect(403);
    await asToken(agent[route.write](route.writeUrl), token).send({ name: "Sneaky", parentId: 1 }).expect(403);
  }
  expect(await countRows()).toBe(before);
});

test("an anonymous caller gets 401 on every audio sub-router", async () => {
  const agent = createHttpAgent();
  for (const route of routes) {
    expect((await agent.get(route.read)).status).toBe(401);
    expect((await agent[route.write](route.writeUrl).send({ name: "Sneaky" })).status).toBe(401);
  }
});

test("a GM reads every audio sub-router", async () => {
  const agent = createHttpAgent();
  const { token } = await createGm();
  for (const route of routes) expect((await asToken(agent.get(route.read), token)).status).toBe(200);
});

test("pack lookup and deletion refuse anonymous callers and players before looking up an ID", async () => {
  const agent = createHttpAgent();
  const { token } = await createPlayer();
  for (const method of ["get", "delete"] as const) {
    expect((await agent[method]("/api/audio/packs/1")).status).toBe(401);
    expect((await asToken(agent[method]("/api/audio/packs/1"), token)).status).toBe(403);
  }
});

test("the download namespace refuses a player and a tokenless socket, and tells a GM", async () => {
  const { token: playerToken } = await createPlayer();
  const { token: gmToken } = await createGm();
  const server = await startSocketServer();
  await expect(server.connect("/download", playerToken)).rejects.toThrow(/GM only/i);
  await expect(server.connect("/download", "")).rejects.toThrow(/token required/i);
  const gm = await server.connect("/download", gmToken);
  const received = waitForEvent(gm, AudioEventTypes.FILE_METADATA_FETCHED);
  emitAudioDownloadMetadata("job-1", 5, 3);
  expect(await received).toMatchObject([{
    type: "DownloadMetadata",
    payload: { jobId: "job-1", folderId: 5, totalFiles: 3 },
  }]);
});
