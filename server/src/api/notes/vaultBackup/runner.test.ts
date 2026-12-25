import fs, { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

let base: string;
let vault: string;
let location: string;
let runner: typeof import("./runner.js");

const settled = async () => {
  await vi.waitFor(async () => expect((await runner.getBackups()).running).toBeNull(), { timeout: 10_000 });
  return runner.getBackups();
};
const vaultId = async () => (await runner.getBackups()).vaultId!;

/** Holds whatever runs next at the first stored file it looks at, until the returned function is called. */
function hold(): () => void {
  let release = () => {};
  const held = new Promise<void>(resolve => { release = resolve; });
  const realOpen = fs.open;
  vi.spyOn(fs, "open").mockImplementation(async (file, flags, mode) => {
    if (String(file).includes(`${path.sep}objects${path.sep}`)) await held;
    return realOpen(file, flags, mode);
  });
  return release;
}

beforeEach(async () => {
  base = await fs.realpath(await mkdtemp(path.join(os.tmpdir(), "vault-backup-")));
  vault = path.join(base, "vault");
  location = path.join(base, "location");
  await mkdir(vault);
  await mkdir(location);
  await writeFile(path.join(vault, "a.md"), "a");
  vi.stubEnv("NOTES_VAULT_DIR", vault);
  vi.stubEnv("NOTES_BACKUP_DIR", location);
  vi.spyOn(console, "error").mockImplementation(() => {});
  // What runs and what failed is kept per process.
  vi.resetModules();
  runner = await import("./runner.js");
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await rm(base, { recursive: true, force: true });
});

test("the first write of a day takes a backup and later ones do not, until the next day", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 24, 23, 0) });
  runner.startDailyBackup();
  // Seen by a request that comes right after the save.
  expect((await runner.getBackups()).running).toMatchObject({ kind: "daily" });
  expect((await settled()).backups).toMatchObject([{ contents: { reason: "daily", files: 1 }, check: { result: "verified" } }]);

  runner.startDailyBackup();
  expect((await settled()).backups).toHaveLength(1);
  vi.setSystemTime(new Date(2026, 11, 25, 0, 30));
  runner.startDailyBackup();
  expect((await settled()).backups).toHaveLength(2);
});

test("a backup made by hand, also by another server, counts as the day's backup, and a damaged one does not", async () => {
  const id = await vaultId();
  const manual = await runner.createBackup(id);
  vi.resetModules();
  runner = await import("./runner.js");
  runner.startDailyBackup();
  expect((await settled()).backups).toHaveLength(1);

  await rm(path.join(location, "vaults", id, "objects"), { recursive: true });
  expect((await runner.verifyBackup(id, manual.id)).check).toMatchObject({ result: "damaged" });
  runner.startDailyBackup();
  expect((await settled()).backups).toMatchObject([{ contents: { reason: "daily" } }, { id: manual.id }]);
});

test("a second action is refused while one runs, and a write during a check still gets its daily backup", async () => {
  const id = await vaultId();
  const first = await runner.createBackup(id);
  await rm(path.join(location, "vaults", id, "objects"), { recursive: true });
  await runner.verifyBackup(id, first.id);

  const release = hold();
  const verifying = runner.verifyBackup(id, first.id);
  await vi.waitFor(async () => expect((await runner.getBackups()).running).toMatchObject({ kind: "verify", backupId: first.id }));
  await expect(runner.createBackup(id)).rejects.toMatchObject({ statusCode: 409, body: { running: { kind: "verify" } } });
  runner.startDailyBackup();
  release();
  await verifying;
  expect((await settled()).backups).toHaveLength(2);
});

test("a failed daily backup is kept for the view, tried again after 15 minutes and cleared by a backup", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 24, 12, 0) });
  await rm(location, { recursive: true });
  runner.startDailyBackup();
  expect(await settled()).toMatchObject({
    location: "unusable",
    dailyFailure: { message: expect.stringContaining("cannot be found") },
    backups: [],
  });
  expect(await readdir(base)).toEqual(["vault"]);

  await mkdir(location);
  vi.setSystemTime(new Date(2026, 11, 24, 12, 14));
  runner.startDailyBackup();
  expect(await settled()).toMatchObject({ backups: [], dailyFailure: { message: expect.any(String) } });
  vi.setSystemTime(new Date(2026, 11, 24, 12, 16));
  runner.startDailyBackup();
  expect(await settled()).toMatchObject({ dailyFailure: null, backups: [{ contents: { reason: "daily" } }] });
});

test("without a location a write does nothing and an action says so", async () => {
  const id = await vaultId();
  vi.stubEnv("NOTES_BACKUP_DIR", "");
  runner.startDailyBackup();
  expect(await runner.getBackups()).toEqual({
    vaultId: id, vaultAvailable: true, location: "unset", locationProblem: null,
    running: null, dailyFailure: null, storedBytes: 0, backups: [],
  });
  await expect(runner.createBackup(id)).rejects.toMatchObject({ statusCode: 503 });
  expect(await readdir(location)).toEqual([]);
});

test("a full disk is a 507, other trouble a 500, and neither names a server path or leaves a backup", async () => {
  const id = await vaultId();
  for (const [code, statusCode] of [["ENOSPC", 507], ["EDQUOT", 507], ["EIO", 500], ["EROFS", 500]] as const) {
    vi.spyOn(fs, "rename").mockRejectedValue(Object.assign(new Error(`${code}: ${location}`), { code }));
    const failure: unknown = await runner.createBackup(id).catch((err: unknown) => err);
    expect(failure).toMatchObject({ statusCode });
    expect((failure as Error).message).not.toContain(base);
    vi.mocked(fs.rename).mockRestore();
  }
  expect((await runner.getBackups()).backups).toEqual([]);
  expect(await readFile(path.join(vault, "a.md"), "utf8")).toBe("a");
});

test("progress counts the files, and an answer without a running backup lists the one that ended", async () => {
  const id = await vaultId();
  for (let i = 0; i < 5; i++) await writeFile(path.join(vault, `${i}.md`), String(i));
  const release = hold();
  const making = runner.createBackup(id);
  await vi.waitFor(async () => expect((await runner.getBackups()).running).toEqual({ kind: "backup", backupId: null, filesDone: 0, filesTotal: 6 }));
  release();
  const made = await making;
  expect(await runner.getBackups()).toMatchObject({ running: null, backups: [{ id: made.id }] });
});

test("what was asked for just before the vault is reorganised does not start while that goes on", async () => {
  const id = await vaultId();
  const { id: backupId } = await runner.createBackup(id);
  // Each has passed its first look and still waits for the backup folder.
  const asked = [runner.createBackup(id), runner.verifyBackup(id, backupId), runner.recoverToNewFolder(id, backupId)];
  const release = runner.holdBackups("The vault is busy");
  // Together: any of them can be refused first.
  for (const answer of await Promise.allSettled(asked)) {
    expect(answer).toMatchObject({ status: "rejected", reason: { statusCode: 409, body: { code: "vault-busy" } } });
  }
  expect(await runner.createBackupBeforeChange(id)).toMatchObject({ contents: { reason: "before-change" } });
  release();
});
