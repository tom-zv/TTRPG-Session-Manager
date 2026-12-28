import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { CampaignSocketEvents as Events } from "shared/sockets/campaigns/types.js";
import type { GalleryIndex, ImageReceipt } from "shared/DTO/gallery/types.js";
import { useTempLibrary } from "../../support/audioLibrary.js";
import { serverConfig } from "src/config/server-config.js";
import { corePool, withTransaction } from "src/db.js";
import campaignService from "src/api/campaigns/campaignService.js";
import { insertAsset, storageKeyUnused } from "src/api/gallery/galleryModel.js";
import { publish } from "src/api/gallery/imageStore.js";
import { createCampaign, createGm, createPlayer } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";
import { emitWithAck, startSocketServer, waitForEvent } from "../../support/socket.js";

useTempLibrary();
let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "gallery-test-"));
  vi.stubEnv("TTRPG_GALLERY_DIR", root);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { force: true, recursive: true });
});

async function table() {
  const agent = createHttpAgent();
  const [gm, mira, orin, later] = await Promise.all([createGm(), createPlayer(), createPlayer(), createPlayer()]);
  const { id } = await createCampaign(gm.user, { members: [mira.user, orin.user] });
  const base = `/api/campaigns/${id}/gallery`;
  const bytes = await sharp({ create: { width: 40, height: 20, channels: 4, background: "#913258" } }).png().toBuffer();
  const upload = () => asToken(agent.post(base + "/images"), gm.token).type("image/png").send(bytes);
  const post = (path: string, data: object) => asToken(agent.post(base + path), gm.token).send(data);
  const patch = (path: string, data: object) => asToken(agent.patch(base + path), gm.token).send(data);
  const get = (account: typeof gm, path: string) => asToken(agent.get(base + path), account.token);
  const index = async (account: typeof gm) => (await get(account, "/index").expect(200)).body as GalleryIndex;
  return { id, agent, base, gm, mira, orin, later, bytes, upload, post, patch, get, index };
}

test("import cleanup cannot classify a still-committing storage key as unused", async () => {
  const { id, gm, bytes } = await table();
  const asset = await publish(bytes);
  const unused = () => withTransaction(corePool, db => storageKeyUnused(db, asset.key));
  expect(await unused()).toBe(true);
  await withTransaction(corePool, async db => {
    await insertAsset(db, { campaignId: id, userId: gm.user.id, gm: true }, asset);
    // A second connection checks the key before it can know the outcome of the first.
    await expect(unused()).rejects.toMatchObject({ code: "ER_LOCK_NOWAIT" });
  });
  expect(await unused()).toBe(false);
});

test("one canonical image, scoped grants, personal history, unread versions and withdrawal", async () => {
  const { id, agent, base, gm, mira, orin, later, upload, post, get, index } = await table();
  const results = await Promise.all([upload(), upload()]);
  expect(results.map(item => item.status).sort()).toEqual([200, 201]);
  const { imageId } = results[0].body as ImageReceipt;
  expect(results[1].body.imageId).toBe(imageId);
  const path = `/images/${imageId}`;
  const send = (expectedRevision: number, target?: typeof mira) => ({
    imageId, expectedRevision, requestId: randomUUID(), mode: "notify",
    ...target ? { audience: "private", userIds: [target.user.id] } : { audience: "party" },
  });
  await agent.get(base + path + "/thumb").expect(401);
  await get(mira, path + "/thumb").expect(404);
  await asToken(agent.post(base + "/shares"), mira.token).send(send(1)).expect(403);
  await post("/shares", send(1, later)).expect(409);
  const friday = send(1, mira);
  const first = (await post("/shares", friday).expect(200)).body.shareId;
  expect((await post("/shares", friday).expect(200)).body).toMatchObject({ replayed: true, shareId: first });
  await post("/shares", { ...friday, mode: "open" }).expect(409);
  await get(mira, path + "/display").expect("Content-Type", /webp/).expect("Cache-Control", /no-store/).expect(200);
  await get(orin, path).expect(404);
  await post("/shares", send(2, orin)).expect(200);
  expect((await index(mira)).images[0].latestShareId).toBe(first);
  const third = (await post("/shares", send(3)).expect(200)).body.shareId;
  await get(later, "/index").expect(404);
  await campaignService.addMember(id, later.user.id);
  const item = (await index(later)).images[0];
  expect(item.history).toHaveLength(1);
  expect(item).toMatchObject({ title: null, unread: false, latestShareId: third });
  expect(JSON.stringify(item)).not.toMatch(/recipients|userIds|audience|digest|revision|storage_key/);
  await get(orin, `/shares/${first}`).expect(404);
  expect((await index(mira)).images[0].history).toHaveLength(2);
  const read = (throughShareId: number) => asToken(agent.put(base + "/read"), mira.token).send({ reads: [{ imageId, throughShareId }] });
  expect((await read(first)).body.unread).toBe(1);
  expect((await read(third)).body.unread).toBe(0);
  await post(path + "/hide", { expectedRevision: 4 }).expect(200);
  await get(mira, path + "/display").expect(404);
  await post("/shares", send(5, orin)).expect(200);
  expect((await index(mira)).images).toEqual([]);
  expect((await index(orin)).images[0].history).toHaveLength(1);
  expect((await index(gm)).images[0].history).toHaveLength(4);
  await campaignService.removeMember(id, orin.user.id);
  await get(orin, path + "/display").expect(404);
  await campaignService.addMember(id, orin.user.id);
  expect((await index(orin)).images[0].unread).toBe(false);
  await campaignService.archiveCampaign(id);
  await get(orin, path + "/thumb").expect(404);
  await campaignService.restoreCampaign(id);
  await get(orin, path + "/thumb").expect(200);
});

test("only the intended campaign watchers receive live events, once, outside combat", async () => {
  const { id, mira, orin, upload, post } = await table();
  const { imageId } = (await upload()).body;
  const server = await startSocketServer();
  const watchers = await Promise.all([mira, mira, orin].map(user => server.connect("/encounter", user.token)));
  for (const socket of watchers) await emitWithAck(socket, Events.WATCH, { campaignId: id });
  const alerts = watchers.map(socket => {
    const listener = vi.fn();
    socket.on(Events.IMAGE_SHARED, listener);
    return listener;
  });
  const changed = vi.fn();
  watchers[2].on(Events.GALLERY_CHANGED, changed);
  const command = { imageId, requestId: randomUUID(), expectedRevision: 1, audience: "private", mode: "open", userIds: [mira.user.id] };
  const live = watchers.slice(0, 2).map(socket => waitForEvent(socket, Events.IMAGE_SHARED));
  const { shareId } = (await post("/shares", command).expect(200)).body;
  await Promise.all(live);
  await post("/shares", command).expect(200);
  expect(changed).not.toHaveBeenCalled();
  const quiet = waitForEvent(watchers[2], Events.GALLERY_CHANGED);
  await post("/shares", { imageId, requestId: randomUUID(), expectedRevision: 2, audience: "party", mode: "quiet" }).expect(200);
  await quiet;
  expect(alerts.map(fn => fn.mock.calls.length)).toEqual([1, 1, 0]);
  expect(alerts[0]).toHaveBeenCalledWith({ campaignId: id, shareId });
});

test("album names, covers, sessions and edits follow the exact grant, even for copies", async () => {
  const { agent, base, gm, mira, orin, upload, post, patch, get, index } = await table();
  const { imageId } = (await upload()).body as ImageReceipt;
  const parent = (await post("/albums", { name: "Port" }).expect(200)).body.id as number;
  const child = (await post("/albums", { name: "Harbor", parentId: parent }).expect(200)).body.id as number;
  await post("/albums", { name: "port" }).expect(409);
  await post("/albums", { name: "Hidden" }).expect(200);
  await patch(`/albums/${parent}`, { parentId: child, expectedRevision: 1 }).expect(400);
  await patch(`/images/${imageId}`, { albumId: child, title: "Beacon", tags: ["docks"], expectedRevision: 1 }).expect(200);
  await patch(`/images/${imageId}`, { title: "Stale", expectedRevision: 1 }).expect(409);
  const { shareId } = (await post("/shares", { imageId, requestId: randomUUID(), expectedRevision: 2, mode: "notify",
    audience: "private", userIds: [mira.user.id] }).expect(200)).body;
  const assignments = [{ shareId, expectedSessionId: null }];
  const session = await post("/sessions", { name: "Daybreak", assignments }).expect(200);
  await post("/sessions", { name: "Stale", assignments }).expect(409);
  expect((await index(mira)).albums.map(a => a.name).sort()).toEqual(["Harbor", "Port"]);
  expect((await index(mira)).sessions).toEqual([{ id: session.body.sessionId, name: "Daybreak" }]);
  expect(await index(orin)).toEqual({ images: [], albums: [], sessions: [] });
  const cmd = { expectedRevision: 3, requestId: randomUUID() };
  const copy = (await post(`/images/${imageId}/copies`, cmd).expect(200)).body as ImageReceipt;
  expect((await post(`/images/${imageId}/copies`, cmd)).body).toMatchObject({ imageId: copy.imageId, reused: true });
  expect((await get(gm, `/images/${copy.imageId}`)).body).toMatchObject({ title: null, albumId: null, history: [] });
  await get(mira, `/images/${copy.imageId}/thumb`).expect(404);
  await asToken(agent.delete(base + `/albums/${child}`), gm.token).send({ expectedRevision: 1 }).expect(409);
  await asToken(agent.put(base + "/sessions/assign"), gm.token).send({
    assignments: [{ shareId, expectedSessionId: session.body.sessionId }], sessionId: null,
  }).expect(200);
  expect((await index(mira)).sessions).toEqual([]);
  const elsewhere = await createCampaign(gm.user, { members: [mira.user] });
  const another = `/api/campaigns/${elsewhere.id}/gallery`;
  await asToken(agent.get(another + `/images/${imageId}/thumb`), mira.token).expect(404);
  await asToken(agent.post(another + "/albums"), gm.token).send({ name: "Wrong", parentId: parent }).expect(404);
});

test("rejects non-images and ambiguous audiences, and retires direct static URLs", async () => {
  const { agent, gm, mira, base, post } = await table();
  await asToken(agent.post(base + "/images"), gm.token).type("image/png").send(Buffer.from("<svg/>")).expect(415);
  await post("/url-preview", { url: "http://127.0.0.1/secret" }).expect(400);
  const command = { requestId: randomUUID(), expectedRevision: 1, imageId: 1, mode: "notify" };
  await post("/shares", { ...command, audience: "party", userIds: [mira.user.id] }).expect(400);
  await post("/shares", { ...command, audience: "private", userIds: [] }).expect(400);
  const legacy = join(serverConfig.publicDir, "images");
  await mkdir(legacy);
  await writeFile(join(legacy, "old.png"), "private legacy art");
  const retired = await agent.get("/images/old.png").expect(404);
  expect(retired.headers["content-type"]).toMatch(/application\/json/);
  await asToken(agent.get("/images/old.png"), mira.token).expect(404);
  await asToken(agent.get("/images/old.png"), gm.token).expect(404);
  await asToken(agent.head("/images/old.png"), gm.token).expect(404);
});
