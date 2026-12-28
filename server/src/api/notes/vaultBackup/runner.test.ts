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
const removeObjects = (id: string) => rm(path.join(location, "vaults", id, "objects"), { recursive: true });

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

/** Change the store between checking the only object and opening it again to copy it. */
function beforeCopy(change: (file: string) => Promise<void>): void {
  const realOpen = fs.open;
  let reads = 0;
  vi.spyOn(fs, "open").mockImplementation(async (file, flags, mode) => {
    if (String(file).includes(`${path.sep}objects${path.sep}`) && ++reads === 2) await change(String(file));
    return realOpen(file, flags, mode);
  });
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

  await removeObjects(id);
  expect((await runner.verifyBackup(id, manual.id)).check).toMatchObject({ result: "damaged" });
  runner.startDailyBackup();
  expect((await settled()).backups).toMatchObject([{ contents: { reason: "daily" } }, { id: manual.id }]);
});

/** Leave the previous check readable while refusing its replacement. */
function refuseCheckWrite(backupId: string) {
  const rename = fs.rename;
  return vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
    if (String(to).endsWith(`${backupId}.check.json`)) throw new Error("Check is read-only");
    await rename(from, to);
  });
}

test("unsaved damage survives Verify, failed Recover and the next save until a repaired backup passes Verify", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 24, 10) });
  const id = await vaultId();
  const first = await runner.createBackup(id);
  expect(first.check?.result).toBe("verified");
  await removeObjects(id);
  const blocked = refuseCheckWrite(first.id);
  const damage = { result: "damaged", damagedPaths: ["a.md"], unsaved: true };
  expect((await runner.verifyBackup(id, first.id)).check).toMatchObject(damage);
  expect((await runner.getBackups()).backups).toMatchObject([{ check: damage }]);
  const failure = await runner.recoverToNewFolder(id, first.id).catch((err: unknown) => err);
  expect(failure).toMatchObject({ statusCode: 422, message: expect.stringMatching(/a\.md.*check result could not be saved/i) });
  expect(await readdir(location)).toEqual(["vaults"]);

  // Backing up the unchanged vault repairs the object, but only another check confirms the old backup.
  vi.setSystemTime(new Date(2026, 11, 24, 11));
  runner.startDailyBackup();
  const { backups } = await settled();
  expect(backups).toMatchObject([
    { contents: { reason: "daily" }, check: { result: "verified" } },
    { id: first.id, check: damage },
  ]);
  blocked.mockRestore();
  await runner.verifyBackup(id, backups[0]!.id);
  expect((await runner.getBackups()).backups[1]?.check).toMatchObject(damage);
  const repaired = await runner.verifyBackup(id, first.id);
  expect(repaired.check?.result).toBe("verified");
  expect(repaired.check?.unsaved).toBeUndefined();
  expect((await runner.getBackups()).backups[1]?.check).toEqual(repaired.check);
});

test("verifying an intact copy in another backup location leaves unsaved damage in the original", async () => {
  const id = await vaultId();
  const first = await runner.createBackup(id);
  const copy = path.join(base, "copy");
  await fs.cp(location, copy, { recursive: true });
  await removeObjects(id);
  const blocked = refuseCheckWrite(first.id);
  await runner.verifyBackup(id, first.id);
  blocked.mockRestore();

  vi.stubEnv("NOTES_BACKUP_DIR", copy);
  expect((await runner.getBackups()).backups[0]?.check).toEqual(first.check);
  await runner.verifyBackup(id, first.id);
  vi.stubEnv("NOTES_BACKUP_DIR", location);
  expect((await runner.getBackups()).backups[0]?.check).toMatchObject({ result: "damaged", unsaved: true });
});

test("when recovery finds damage it publishes nothing and the next save can be recovered byte for byte", async () => {
  const id = await vaultId();
  runner.startDailyBackup();
  const first = (await settled()).backups[0]!;
  await removeObjects(id);
  await expect(runner.recoverToNewFolder(id, first.id)).rejects.toMatchObject({ statusCode: 422 });
  expect(await readdir(location)).toEqual(["vaults"]);

  const saved = Buffer.from("# Next session\r\nRoll 1d6 🎲\n");
  await writeFile(path.join(vault, "a.md"), saved);
  runner.startDailyBackup();
  const { backups } = await settled();
  expect(backups).toMatchObject([
    { contents: { reason: "daily" }, check: { result: "verified" } },
    { id: first.id, check: { result: "damaged" } },
  ]);
  const { folder } = await runner.recoverToNewFolder(id, backups[0]!.id);
  expect(await readFile(path.join(location, folder, "a.md"))).toEqual(saved);
});

test.each(["today", "yesterday"])("damage found in a backup from %s also disqualifies today's backup sharing the lost file", async day => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, day === "today" ? 25 : 24, 10) });
  const id = await vaultId();
  const first = await runner.createBackup(id);
  vi.setSystemTime(new Date(2026, 11, 25, 11));
  const second = await runner.createBackup(id);
  await removeObjects(id);
  expect((await runner.verifyBackup(id, first.id)).check?.result).toBe("damaged");

  vi.setSystemTime(new Date(2026, 11, 25, 12));
  await writeFile(path.join(vault, "a.md"), "new");
  runner.startDailyBackup();
  expect((await settled()).backups).toMatchObject([
    { contents: { reason: "daily" }, check: { result: "verified" } },
    { id: second.id, check: { result: "damaged" } },
    { id: first.id, check: { result: "damaged" } },
  ]);
});

test("a healthy second backup still covers the day when recovery finds the first damaged", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 24, 10) });
  const id = await vaultId();
  const first = await runner.createBackup(id);
  await removeObjects(id);
  await writeFile(path.join(vault, "a.md"), "second");
  vi.setSystemTime(new Date(2026, 11, 24, 11));
  const second = await runner.createBackup(id);
  refuseCheckWrite(first.id);
  await expect(runner.recoverToNewFolder(id, first.id)).rejects.toMatchObject({ statusCode: 422 });

  vi.setSystemTime(new Date(2026, 11, 24, 12));
  runner.startDailyBackup();
  const { backups } = await settled();
  expect(backups).toMatchObject([
    { id: second.id, check: { result: "verified" } },
    { id: first.id, check: { result: "damaged", unsaved: true } },
  ]);
  expect(backups[0]!.check?.checkedAt).not.toBe(second.check?.checkedAt);
});

test.each(["changed", "missing"])("a stored file found %s while copying also prompts a replacement", async damage => {
  const id = await vaultId();
  const first = await runner.createBackup(id);
  beforeCopy(file => damage === "missing" ? rm(file) : writeFile(file, "b"));
  await expect(runner.recoverToNewFolder(id, first.id)).rejects.toMatchObject({ statusCode: 422 });
  vi.mocked(fs.open).mockRestore();
  expect(await readdir(path.join(location, "recovered"))).toEqual([]);

  runner.startDailyBackup();
  expect((await settled()).backups).toMatchObject([
    { contents: { reason: "daily" } }, { id: first.id, check: { result: "damaged" } },
  ]);
});

test.each(["full disk", "unplugged store"])("a recovery failure (%s) leaves today's backup alone", async problem => {
  const id = await vaultId();
  const first = await runner.createBackup(id);
  const unplugged = path.join(base, "unplugged");
  if (problem === "unplugged store") {
    beforeCopy(() => fs.rename(location, unplugged));
  } else {
    const realOpen = fs.open;
    vi.spyOn(fs, "open").mockImplementation(async (file, flags, mode) => {
      const handle = await realOpen(file, flags, mode);
      if (String(file).endsWith(`${path.sep}a.md`) && flags === "wx") {
        handle.writeFile = async () => { throw Object.assign(new Error("full"), { code: "ENOSPC" }); };
      }
      return handle;
    });
  }
  await expect(runner.recoverToNewFolder(id, first.id)).rejects.toMatchObject({
    statusCode: problem === "full disk" ? 507 : 503,
  });
  vi.mocked(fs.open).mockRestore();
  if (problem === "unplugged store") await fs.rename(unplugged, location);
  runner.startDailyBackup();
  expect(await runner.getBackups()).toMatchObject({
    running: null, dailyFailure: null, backups: [{ id: first.id, check: { result: "verified" } }],
  });
});

test.each(["recovery", "verify"])("during %s a second action is refused but a save still gets a replacement if damage is found", async kind => {
  const id = await vaultId();
  const first = await runner.createBackup(id);
  await removeObjects(id);
  const release = hold();
  const checking = kind === "verify" ? runner.verifyBackup(id, first.id) : runner.recoverToNewFolder(id, first.id);
  await vi.waitFor(async () => expect((await runner.getBackups()).running).toMatchObject({ kind, backupId: first.id }));
  await expect(runner.createBackup(id)).rejects.toMatchObject({ statusCode: 409, body: { running: { kind } } });
  runner.startDailyBackup();
  release();
  const result = await checking.catch((err: unknown) => err);
  expect(result).toMatchObject(kind === "verify" ? { check: { result: "damaged" } } : { statusCode: 422 });
  expect((await settled()).backups).toMatchObject([{ contents: { reason: "daily" } }, { id: first.id }]);
});

test("a failed replacement waits 15 minutes, then a save held up by a move is enough to retry", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 24, 12) });
  const id = await vaultId();
  const first = await runner.createBackup(id);
  await removeObjects(id);
  await runner.verifyBackup(id, first.id);
  await rm(path.join(vault, "a.md"));
  runner.startDailyBackup();
  const { dailyFailure } = await settled();
  expect(dailyFailure).not.toBeNull();
  const retryAt = Date.parse(dailyFailure!.failedAt) + 15 * 60 * 1000;

  await writeFile(path.join(vault, "a.md"), "new");
  vi.setSystemTime(new Date(2026, 11, 24, 12, 14));
  runner.startDailyBackup();
  expect((await settled()).backups).toHaveLength(1);
  const release = runner.holdBackups("Moving");
  runner.startDailyBackup();
  expect((await runner.getBackups()).running).toBeNull();
  vi.setSystemTime(retryAt);
  release();
  expect(await settled()).toMatchObject({
    dailyFailure: null, backups: [{ contents: { reason: "daily" } }, { id: first.id }],
  });
});

test("another server's backup hides the warning immediately and clears it once the next save finds it", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 24, 12) });
  const id = await vaultId();
  await rm(location, { recursive: true });
  runner.startDailyBackup();
  expect((await settled()).dailyFailure).not.toBeNull();
  await mkdir(location);
  vi.resetModules();
  const other = await import("./runner.js");
  const manual = await other.createBackup(id);
  expect(await runner.getBackups()).toMatchObject({ dailyFailure: null, backups: [{ id: manual.id }] });

  // The list alone doesn't forget the failure if the evidence goes away.
  const unplugged = path.join(base, "unplugged");
  await fs.rename(location, unplugged);
  expect((await runner.getBackups()).dailyFailure).not.toBeNull();
  await fs.rename(unplugged, location);
  vi.setSystemTime(new Date(2026, 11, 24, 12, 16));
  runner.startDailyBackup();
  expect((await settled()).backups).toMatchObject([{ id: manual.id }]);
  await fs.rename(location, unplugged);
  expect((await runner.getBackups()).dailyFailure).toBeNull();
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
