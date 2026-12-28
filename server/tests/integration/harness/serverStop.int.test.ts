import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs/promises";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import { io, type Socket } from "socket.io-client";
import { afterEach, expect, test, vi } from "vitest";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import encounterService from "src/api/encounters/encounterService.js";
import { corePool } from "src/db.js";
import { addEntity, encounterRequest } from "../../fixtures/encounters.js";
import { forkAiServer } from "../../support/aiServer.js";
import { createCampaign, createGm } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";
import { joinEncounter } from "../../support/scriptedEncounterClient.js";
import { isAlive } from "../../support/scriptedAgent.js";
import { emitWithAck, waitForEvent } from "../../support/socket.js";

const undo: (() => unknown)[] = [];
afterEach(async () => { for (const step of undo.splice(0).reverse()) await step(); });

async function tempDirectory(): Promise<string> {
  const directory = await fs.mkdtemp(path.join(tmpdir(), "ttrpg-stop-"));
  undo.push(() => fs.rm(directory, { recursive: true, force: true }));
  return directory;
}

/** A server of its own on a free port, as `npm start` runs one. */
async function startServer(env: Record<string, string> = {}) {
  const child: ChildProcess = forkAiServer(env);
  undo.push(() => child.kill("SIGKILL"));
  const ended = once(child, "exit") as Promise<[number | null, NodeJS.Signals | null]>;
  const [port] = await once(child, "message") as [number];
  return { child, port, url: `http://127.0.0.1:${port}`, exitCode: async () => (await ended)[0] };
}

/** Holds a row, so that a write of it in the other server waits until the answered function is called. */
async function holdRow(table: string, column: string, id: number): Promise<() => Promise<void>> {
  const connection: PoolConnection = await corePool.getConnection();
  await connection.beginTransaction();
  await connection.query("SELECT 1 FROM ?? WHERE ?? = ? FOR UPDATE", [table, column, id]);
  let isHeld = true;
  const release = async () => {
    if (!isHeld) return;
    isHeld = false;
    await connection.rollback();
    connection.release();
  };
  undo.push(release);
  return release;
}

/** MySQL renews this table only when nobody read it for a tenth of a second. */
const waitForWaiting = (writes: number) => vi.waitFor(async () => {
  const [rows] = await corePool.query<RowDataPacket[]>("SELECT 1 FROM information_schema.INNODB_TRX WHERE trx_state = 'LOCK WAIT'");
  expect(rows).toHaveLength(writes);
}, { timeout: 8000, interval: 150 });

/** Saves over one connection, which stays open afterwards. */
function browser(port: number, token: string) {
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  undo.push(() => agent.destroy());
  const save = (method: string, route: string, sent: object, signal?: AbortSignal) => new Promise<{ status: number; body: string }>((resolve, reject) => {
    const request = http.request({
      port, host: "127.0.0.1", agent, signal, method, path: `/api/campaigns/${route}`,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    }, response => {
      let body = "";
      response.setEncoding("utf8").on("data", (text: string) => { body += text; }).on("end", () => resolve({ status: response.statusCode!, body }));
      response.on("error", reject);
    });
    request.on("error", reject);
    request.end(JSON.stringify(sent));
  });
  return { save, rename: (id: number, name: string) => save("PATCH", String(id), { name }) };
}

const nameOf = async (id: number) =>
  (await corePool.query<RowDataPacket[]>("SELECT name FROM core.campaigns WHERE id = ?", [id]))[0][0]!.name as string;

/** `npm start` passes the signal of its own stop on, so the server gets it more than once. */
async function stop(child: ChildProcess): Promise<void> {
  child.kill("SIGTERM");
  await pause(30);
  child.kill("SIGTERM");
}

test("a stopped server finishes the saves it has taken, takes no new one and ends", async () => {
  const gm = await createGm();
  const [first, second] = [await createCampaign(gm.user), await createCampaign(gm.user)];
  const { child, port, exitCode } = await startServer();
  const [one, two] = [browser(port, gm.token), browser(port, gm.token)];
  const [releaseFirst, releaseSecond] = [await holdRow("core.campaigns", "id", first.id), await holdRow("core.campaigns", "id", second.id)];
  const saves = [one.rename(first.id, "Saved first"), two.rename(second.id, "Saved second")];
  await waitForWaiting(2);

  await stop(child);
  expect((await browser(port, gm.token).rename(first.id, "Too late")).status).toBe(503);
  await releaseFirst();
  expect((await saves[0]).status).toBe(200);
  expect((await one.rename(first.id, "Too late")).status).toBe(503);
  await releaseSecond();
  expect((await saves[1]).status).toBe(200);
  expect(await exitCode()).toBe(0);

  expect(await nameOf(first.id)).toBe("Saved first");
  expect(await nameOf(second.id)).toBe("Saved second");
}, 20_000);

test("a save whose browser went away is finished too", async () => {
  const gm = await createGm();
  const campaign = await createCampaign(gm.user);
  const { child, port, exitCode } = await startServer();
  const release = await holdRow("core.campaigns", "id", campaign.id);
  const closing = new AbortController();
  const save = browser(port, gm.token).save("POST", `${campaign.id}/archive`, {}, closing.signal);
  await waitForWaiting(1);
  closing.abort();
  await expect(save).rejects.toThrow();
  await stop(child);
  // Long enough for a server that forgot the save to be gone.
  await pause(300);
  await release();
  expect(await exitCode()).toBe(0);
  const [[row]] = await corePool.query<RowDataPacket[]>("SELECT archived_at FROM core.campaigns WHERE id = ?", [campaign.id]);
  expect(row!.archived_at).not.toBeNull();
}, 20_000);

test.each(["websocket", "polling"])("live actions already sent are saved and answered before the board loses its connection (%s)", async transport => {
  const gm = await createGm();
  const campaign = await createCampaign(gm.user);
  const encounterId = await encounterService.insertEncounter("dnd5e", {
    system_id: await encounterService.getSystemId("dnd5e"), campaign_id: campaign.id, name: "Stop", gm_notes: [],
  }, gm.user);
  const created = await asToken(createHttpAgent().post("/api/dnd5e/entities"), gm.token)
    .send({ data: { name: "Scout", role: "creature", hp: 10 }, placement: { campaignIds: null, hidden: false } }).expect(201);
  const scout = (created.body as { entity: DnD5eEntityDetails }).entity.templateId;
  const connect = async (url: string): Promise<Socket> => {
    const socket = io(`${url}/encounter`, { auth: { token: gm.token }, transports: [transport], forceNew: true, reconnection: false });
    undo.push(() => socket.disconnect());
    await waitForEvent(socket, "connect");
    return socket;
  };

  const { child, url, exitCode } = await startServer();
  const board = await connect(url);
  const { version } = await joinEncounter(board, encounterId);
  const act = () => emitWithAck(board, "encounter:request", encounterRequest([addEntity(scout)], { encounterId, baseVersion: version }), 10_000);
  const disconnected = new Promise<string>(resolve => { board.once("disconnect", resolve); });
  const release = await holdRow("dnd5e.encounter_snapshots", "encounter_id", encounterId);
  // The second waits in the encounter's queue behind the first.
  const sent = [act(), act()];
  await waitForWaiting(1);
  await stop(child);
  expect(await act()).toMatchObject({ success: false });
  expect(board.connected).toBe(true);
  await release();
  expect(await Promise.all(sent)).toEqual([{ success: true }, { success: true }]);
  // Any other reason would keep the page from connecting again by itself.
  expect(await disconnected).toBe("transport close");
  expect(await exitCode()).toBe(0);

  const next = await startServer();
  const state = await joinEncounter(await connect(next.url), encounterId);
  expect(state.version).toBe(version + 2);
  expect(state.entityStates).toHaveLength(2);
}, 30_000);

test("a server with nothing to finish ends at once, also with a page connected and a sound still playing", async () => {
  const gm = await createGm();
  const directory = await tempDirectory();
  await fs.mkdir(path.join(directory, "audio/music"), { recursive: true });
  // More than the connection takes without a listener who reads on.
  await fs.writeFile(path.join(directory, "audio/music/long.mp3"), Buffer.alloc(32 * 1024 * 1024));
  const { child, port, url, exitCode } = await startServer({ TTRPG_PUBLIC_DIR: directory });
  const session = await fetch(`${url}/api/auth/user-session`, { headers: { Authorization: `Bearer ${gm.token}` } });
  const sound = http.get(`${url}/audio/music/long.mp3`, { headers: { Cookie: session.headers.getSetCookie().map(cookie => cookie.split(";")[0]).join("; ") } });
  undo.push(() => sound.destroy());
  const [playing] = await once(sound, "response") as [http.IncomingMessage];
  expect(playing.statusCode).toBe(200);
  playing.on("error", () => {});
  const page = io(`${url}/encounter`, { auth: { token: gm.token }, forceNew: true, reconnection: false });
  undo.push(() => page.disconnect());
  await waitForEvent(page, "connect");
  const since = performance.now();
  child.kill("SIGTERM");
  expect(await exitCode()).toBe(0);
  expect(performance.now() - since).toBeLessThan(2000);
  await expect(browser(port, gm.token).rename(1, "Too late")).rejects.toThrow(/ECONNREFUSED/);
}, 20_000);

test.each([["at its deadline", null], ["at a second signal", 1200]] as const)("a save that does not end is given up %s", async (_when, again) => {
  const gm = await createGm();
  const campaign = await createCampaign(gm.user);
  const { child, port, exitCode } = await startServer();
  await holdRow("core.campaigns", "id", campaign.id);
  const save = browser(port, gm.token).rename(campaign.id, "Given up").then(({ status }) => status, () => "cut off");
  await waitForWaiting(1);
  const since = performance.now();
  await stop(child);
  if (again) {
    await pause(again);
    child.kill("SIGTERM");
  }
  expect(await exitCode()).toBe(1);
  expect(await save).toBe("cut off");
  const took = performance.now() - since;
  // `tsx watch` kills after five seconds.
  expect(took).toBeGreaterThan(again ?? 3500);
  expect(took).toBeLessThan(again ? 3000 : 4900);
}, 20_000);

test("a backup under way is broken off without a half set, a running mysqldump or a held lock", async () => {
  const directory = await tempDirectory();
  const [bin, sets, pidFile] = ["bin", "sets", "pid"].map(name => path.join(directory, name)) as [string, string, string];
  await fs.mkdir(bin);
  await fs.writeFile(path.join(bin, "mysqldump"), `#!/bin/sh\necho "CREATE TABLE half"\necho $$ > "${pidFile}"\nexec sleep 60\n`, { mode: 0o755 });
  const { child, exitCode } = await startServer({ TEST_BACKUP_DIR: sets, PATH: `${bin}${path.delimiter}${process.env.PATH}` });
  const pid = await vi.waitFor(async () => {
    const found = Number(await fs.readFile(pidFile, "utf8"));
    expect(found).toBeGreaterThan(0);
    return found;
  }, 8000);
  undo.push(() => { if (isAlive(pid)) process.kill(pid, "SIGKILL"); });

  const since = performance.now();
  await stop(child);
  expect(await exitCode()).toBe(0);
  expect(performance.now() - since).toBeLessThan(2000);
  await vi.waitFor(() => expect(isAlive(pid)).toBe(false), 2000);
  expect(await fs.readdir(sets)).toEqual([]);
  await vi.waitFor(async () => {
    const [[lock]] = await corePool.query<RowDataPacket[]>("SELECT IS_FREE_LOCK('ttrpg_automatic_backup') AS isFree");
    expect(lock!.isFree).toBe(1);
  }, 2000);
}, 20_000);

test("a server that waits for another one's backup does not keep its end waiting", async () => {
  const other = await corePool.getConnection();
  undo.push(() => other.destroy());
  await other.query("SELECT GET_LOCK('ttrpg_automatic_backup', 0)");
  const directory = await tempDirectory();
  const { child, exitCode } = await startServer({ TEST_BACKUP_DIR: directory });
  await vi.waitFor(async () => {
    const [rows] = await corePool.query<RowDataPacket[]>("SELECT 1 FROM information_schema.PROCESSLIST WHERE STATE = 'User lock'");
    expect(rows).toHaveLength(1);
  }, 8000);
  const since = performance.now();
  child.kill("SIGTERM");
  expect(await exitCode()).toBe(0);
  expect(performance.now() - since).toBeLessThan(2000);
}, 20_000);

test.each(["whole", "half"])("an upload broken off before it was looked at does not keep a later end waiting (%s sent)", async sent => {
  const gm = await createGm();
  const { child, port, exitCode } = await startServer({ TTRPG_PUBLIC_DIR: await tempDirectory() });
  // The session is looked up first, which this holds until the browser is gone.
  const connection = await corePool.getConnection();
  undo.push(() => connection.destroy());
  await connection.query("LOCK TABLES core.users WRITE, core.sessions WRITE");
  const body = '--x\r\nContent-Disposition: form-data; name="files"; filename="a.mp3"\r\nContent-Type: audio/mpeg\r\n\r\naaaa\r\n--x--\r\n';
  const upload = http.request({
    port, host: "127.0.0.1", method: "POST", path: "/api/audio/files/upload",
    headers: { Authorization: `Bearer ${gm.token}`, "Content-Type": "multipart/form-data; boundary=x", "Content-Length": body.length + (sent === "whole" ? 0 : 1000) },
  });
  upload.on("error", () => {});
  upload.write(body);
  await vi.waitFor(async () => {
    const [rows] = await connection.query<RowDataPacket[]>("SELECT 1 FROM information_schema.PROCESSLIST WHERE STATE LIKE 'Waiting for table%'");
    expect(rows.length).toBeGreaterThan(0);
  }, 8000);
  upload.destroy();
  await pause(200);
  await connection.query("UNLOCK TABLES");
  await pause(200);
  const since = performance.now();
  child.kill("SIGTERM");
  expect(await exitCode()).toBe(0);
  expect(performance.now() - since).toBeLessThan(2000);
}, 20_000);
