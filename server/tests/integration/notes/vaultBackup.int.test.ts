import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { NoteBackupDTO, NoteBackupsDTO, NoteRecoveryDTO } from "shared/DTO/notes/types.js";
import { createGm, createPlayer } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";

const agent = createHttpAgent();
let base: string;
let vault: string;
let location: string;
let token: string;
/** Every answer of a test, to look for server paths in. */
let answers: string[];

async function get(): Promise<NoteBackupsDTO> {
  const { body } = await asToken(agent.get("/api/notes/backups"), token).expect(200);
  answers.push(JSON.stringify(body));
  return body as NoteBackupsDTO;
}

async function post<T = { message: string }>(url: string, body: object, status: number): Promise<T> {
  const response = await asToken(agent.post("/api/notes" + url), token).send(body).expect(status);
  answers.push(JSON.stringify(response.body));
  return response.body as T;
}

const idle = async (): Promise<NoteBackupsDTO> => {
  await vi.waitFor(async () => expect((await get()).running).toBeNull(), { timeout: 10_000 });
  return get();
};

async function save(text: string): Promise<void> {
  const note = await asToken(agent.get("/api/notes/note?path=Index.md"), token).expect(200);
  await asToken(agent.put("/api/notes/note?path=Index.md"), token)
    .set("Content-Type", "text/markdown")
    .set("If-Match", `"${note.body.hash}"`)
    .send(text)
    .expect(200);
}

/** Holds the next action at the first stored file it looks at. */
function hold(): () => void {
  let release = () => {};
  const held = new Promise<void>(resolve => { release = resolve; });
  const realOpen = fs.open;
  vi.spyOn(fs, "open").mockImplementation(async (file, flags, mode) => {
    // The save itself waits for the text it replaces, which is kept beside the backups.
    if (String(file).includes(`${path.sep}objects${path.sep}`) && !String(file).includes(`${path.sep}versions${path.sep}`)) await held;
    return realOpen(file, flags, mode);
  });
  return release;
}

beforeEach(async () => {
  base = await fs.mkdtemp(path.join(os.tmpdir(), "vault-backup-"));
  vault = path.join(base, "vault");
  location = path.join(base, "location");
  await fs.mkdir(path.join(vault, "Campaign"), { recursive: true });
  await fs.mkdir(location);
  await fs.writeFile(path.join(vault, "Index.md"), "# Index\n");
  await fs.writeFile(path.join(vault, "Campaign/Session 1.md"), "# Session 1\n");
  vi.stubEnv("NOTES_VAULT_DIR", vault);
  vi.stubEnv("NOTES_BACKUP_DIR", location);
  token = (await createGm()).token;
  answers = [];
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await fs.rm(base, { recursive: true, force: true });
});

test("a GM backs up, verifies and recovers, also once the vault is gone, and no answer holds a server path", async () => {
  const { vaultId, location: state, backups } = await get();
  expect([state, backups]).toEqual(["ready", []]);

  const made = await post<NoteBackupDTO>("/backups", { vaultId }, 201);
  expect(made).toMatchObject({ contents: { reason: "manual", files: 2, folders: 1 }, check: { result: "verified" } });
  expect(await post<NoteBackupDTO>("/backups/verify", { vaultId, backupId: made.id }, 200)).toMatchObject({ id: made.id, check: { result: "verified" } });
  const recovery = await post<NoteRecoveryDTO>("/recovery", { vaultId, backupId: made.id }, 201);
  expect(await fs.readFile(path.join(location, recovery.folder, "Campaign/Session 1.md"), "utf8")).toBe("# Session 1\n");

  await fs.rm(vault, { recursive: true });
  expect(await get()).toMatchObject({ vaultId, vaultAvailable: false, backups: [{ id: made.id }] });
  await post("/backups", { vaultId }, 503);
  await post("/backups/verify", { vaultId, backupId: made.id }, 200);
  await post("/recovery", { vaultId, backupId: made.id }, 201);
  expect(answers.join("\n")).not.toContain(base);
});

test("anonymous callers get 401 and players 403 before their body is read", async () => {
  const player = await createPlayer();
  const requests = () => [
    agent.get("/api/notes/backups"),
    ...["/backups", "/backups/verify", "/recovery"].map(url =>
      agent.post("/api/notes" + url).set("Content-Type", "application/json").send("{not json")),
  ];
  for (const request of requests()) await request.expect(401);
  for (const request of requests()) await asToken(request, player.token).expect(403);
  expect(await fs.readdir(location)).toEqual([]);
});

test("another vault, a bad or unknown ID, a damaged backup and a missing location are refused", async () => {
  const { vaultId } = await get();
  const other = "0".repeat(64);
  await post("/backups", { vaultId: other }, 412);
  await post("/backups", {}, 400);
  expect(await fs.readdir(location)).toEqual([]);

  const { id } = await post<NoteBackupDTO>("/backups", { vaultId }, 201);
  for (const url of ["/backups/verify", "/recovery"]) {
    await post(url, { vaultId: other, backupId: id }, 412);
    await post(url, { vaultId }, 400);
    await post(url, { vaultId, backupId: "../../vault" }, 400);
    await post(url, { vaultId, backupId: id.replace(/.{64}$/, other) }, 404);
  }

  await fs.rm(path.join(location, "vaults", vaultId!, "objects"), { recursive: true });
  expect(await post<NoteBackupDTO>("/backups/verify", { vaultId, backupId: id }, 200)).toMatchObject({ check: { result: "damaged", damagedFiles: 2 } });
  expect((await post("/recovery", { vaultId, backupId: id }, 422)).message).toContain("Campaign/Session 1.md");
  expect(await fs.readdir(location)).toEqual(["vaults"]);

  await fs.rm(location, { recursive: true });
  expect(await get()).toMatchObject({ location: "unusable", locationProblem: expect.any(String), backups: [] });
  await post("/backups", { vaultId }, 503);
  expect(await fs.readdir(base)).toEqual(["vault"]);
  expect(answers.join("\n")).not.toContain(base);
});

test("a save starts the day's backup without waiting for it, and nothing else runs beside it", async () => {
  const release = hold();
  await save("# Index\nchanged\n");
  const { vaultId, running } = await get();
  expect(running).toMatchObject({ kind: "daily" });
  expect(await post("/backups", { vaultId }, 409)).toMatchObject({ running: { kind: "daily" } });
  release();
  expect((await idle()).backups).toMatchObject([{ contents: { reason: "daily" } }]);

  await save("# Index\nagain\n");
  await asToken(agent.post("/api/notes/note"), token).send({ path: "New.md", vaultId }).expect(201);
  expect((await idle()).backups).toHaveLength(1);
});

test("after recovery refuses a damaged daily backup, the next save can be recovered from a new one", async () => {
  await save("# First save\n");
  const { vaultId, backups } = await idle();
  expect(backups).toMatchObject([{ contents: { reason: "daily" } }]);
  const backupId = backups[0]!.id;
  await fs.rm(path.join(location, "vaults", vaultId!, "objects"), { recursive: true });
  await post("/recovery", { vaultId, backupId }, 422);

  const saved = "# Second save\nThe party’s map 🎲\n";
  await save(saved);
  const list = await idle();
  expect(list.backups).toMatchObject([
    { contents: { reason: "daily" }, check: { result: "verified" } },
    { id: backupId, check: { result: "damaged" } },
  ]);
  const { folder } = await post<NoteRecoveryDTO>("/recovery", { vaultId, backupId: list.backups[0]!.id }, 201);
  expect(await fs.readFile(path.join(location, folder, "Index.md"))).toEqual(Buffer.from(saved));
  expect(await fs.readFile(path.join(location, folder, "Campaign/Session 1.md"))).toEqual(Buffer.from("# Session 1\n"));
});

// Last: the failure is remembered for the rest of the process.
test("a daily backup that fails does not fail the save and is told by the list", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  await fs.rm(location, { recursive: true });
  const { vaultId } = await get();
  await asToken(agent.post("/api/notes/note"), token).send({ path: "New.md", vaultId }).expect(201);
  expect((await idle()).dailyFailure).toMatchObject({ message: expect.any(String) });

  await fs.mkdir(location);
  await post("/backups", { vaultId }, 201);
  expect((await get()).dailyFailure).toBeNull();
});

test("with no vault configured the backups answer 503, as a note does", async () => {
  vi.stubEnv("NOTES_VAULT_DIR", "");
  const { body } = await asToken(agent.get("/api/notes/backups"), token).expect(503);
  expect(body).toEqual({ message: expect.any(String) });
});
