import { fork } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import fs, { chmod, lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, stat, symlink, truncate, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { serverConfig } from "src/config/server-config.js";
import { describeBackup, listBackupIds, readUsage } from "./listBackups.js";
import { resolveBackupContext } from "./location.js";
import { checkBackup, recoverBackup } from "./recoverBackup.js";
import { takeBackup } from "./takeBackup.js";

const serverFolder = path.resolve(import.meta.dirname, "../../../..");
const childFile = path.join(serverFolder, "tests/fixtures/vaultBackupChild.ts");
const canDenyReads = typeof process.getuid === "function" && process.getuid() !== 0;
const quiet = () => {};

let base: string;
let vault: string;
let location: string;
let saved: Record<string, string | undefined>;

async function put(rel: string, content: string | Buffer, root = vault): Promise<string> {
  const abs = path.join(root, ...rel.split("/"));
  await mkdir(path.dirname(abs), { recursive: true });
  await writeFile(abs, content);
  return abs;
}

/** Every entry under `root` with its bytes' hash, and its times when `withTimes`. */
async function listing(root: string, withTimes: boolean): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  for (const rel of (await readdir(root, { recursive: true })).sort()) {
    const abs = path.join(root, rel);
    const stats = await lstat(abs, { bigint: true });
    let what = stats.isDirectory() ? "folder" : stats.isSymbolicLink() ? "link" : "file";
    if (stats.isFile()) what = createHash("sha256").update(await readFile(abs)).digest("hex");
    result[rel] = withTimes ? `${what} ${stats.mtimeNs} ${stats.ino}` : what;
  }
  return result;
}

async function open() {
  const context = await resolveBackupContext();
  if (context.location.state !== "ready" || !context.vaultId || !context.store) throw new Error(JSON.stringify(context));
  return { ...context, base: context.location.base, vaultId: context.vaultId, store: context.store };
}

async function backUp(): Promise<string> {
  const { root, base: place, vaultId, configured } = await open();
  return takeBackup({ root: root!, base: place, vaultId, configured }, "manual", quiet);
}

async function check(id: string) {
  const { store, vaultId } = await open();
  return (await checkBackup(store, vaultId, id, quiet)).check;
}

async function recover(id: string) {
  const { base: place, store, vaultId } = await open();
  return recoverBackup(place, store, vaultId, id, quiet);
}

async function backupIds(): Promise<string[]> {
  return listBackupIds((await open()).store);
}

const recoveredFolders = () => readdir(path.join(location, "recovered")).catch(() => []);

async function objectOf(content: string | Buffer): Promise<string> {
  const hash = createHash("sha256").update(content).digest("hex");
  return path.join((await open()).store, "objects", hash.slice(0, 2), hash);
}

const inventoryOf = async (id: string) => path.join((await open()).store, "backups", `${id}.json`);

/** Rewrites an inventory with a checksum that fits, as only someone who knows the format could. */
async function forgeInventory(id: string, change: (inventory: { reason: string; files: { path: string }[] }) => void): Promise<string> {
  const abs = await inventoryOf(id);
  const inventory = JSON.parse(await readFile(abs, "utf8"));
  change(inventory);
  const bytes = JSON.stringify(inventory);
  const forged = id.slice(0, id.indexOf("-") + 1) + createHash("sha256").update(bytes).digest("hex");
  await writeFile(await inventoryOf(forged), bytes);
  return forged;
}

beforeEach(async () => {
  const { NOTES_VAULT_DIR, NOTES_BACKUP_DIR } = process.env;
  saved = { NOTES_VAULT_DIR, NOTES_BACKUP_DIR };
  base = await fs.realpath(await mkdtemp(path.join(os.tmpdir(), "vault-backup-")));
  vault = path.join(base, "My Vault");
  location = path.join(base, "location");
  await mkdir(vault);
  await mkdir(location);
  process.env.NOTES_VAULT_DIR = vault;
  process.env.NOTES_BACKUP_DIR = location;
  vi.spyOn(console, "error").mockImplementation(quiet);
});

afterEach(async () => {
  vi.restoreAllMocks();
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  await rm(base, { recursive: true, force: true });
});

test("a recovered backup has the same paths, bytes, times and empty folders, and the vault is never written to", async () => {
  await put("Session 1.md", "\uFEFF# One\r\nTwo\r\n");
  await put("Bad bytes.md", Buffer.from([0x23, 0x20, 0xff, 0xfe, 0xc3, 0x28]));
  await put("Files/Rules.pdf", Buffer.concat([Buffer.from("%PDF-1.7\n"), randomBytes(500)]));
  await put("Files/Board.canvas", '{"nodes":[]}');
  await put("Files/LICENSE", "no extension");
  await put("Files/nothing.txt", "");
  await put("Zoë 🐉/A note with spaces.md", "dragon");
  await put("Zoë 🐉/copy.md", "dragon");
  await put("Files/audio.wav", randomBytes(11 * 1024 * 1024));
  await mkdir(path.join(vault, "Empty", "Deeper"), { recursive: true });
  await utimes(path.join(vault, "Files/LICENSE"), 1_000_000_000.5, 1_000_000_000.5);
  const visible = await listing(vault, false);
  await put(".obsidian/app.json", "{}");
  await put("Files/.hidden", "x");
  const before = await listing(vault, true);

  const id = await backUp();
  expect(await check(id)).toMatchObject({ result: "verified", damagedFiles: 0 });
  const recovery = await recover(id);

  expect(recovery.folder).toMatch(/^recovered\/My Vault \d{4}-\d\d-\d\d \d\d\.\d\d\.\d\d$/);
  expect(recovery).toMatchObject({ files: 9, folders: 4 });
  const copy = path.join(location, recovery.folder);
  expect(await listing(copy, false)).toEqual(visible);
  expect((await stat(path.join(copy, "Files/LICENSE"))).mtimeMs).toBe(1_000_000_000_500);
  expect(await listing(vault, true)).toEqual(before);

  const { store, vaultId } = await open();
  const described = await describeBackup(store, vaultId, id);
  expect(described.contents).toMatchObject({ reason: "manual", files: 9, folders: 4, excluded: { hidden: 2, symlinks: 0 } });
  // The two equal notes are stored once.
  expect(await readUsage(store)).toBe(described.contents!.bytes - "dragon".length);
});

test("a second recovery in the same second gets its own folder", async () => {
  await put("a.md", "a");
  const id = await backUp();
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    const first = await recover(id);
    const second = await recover(id);
    expect(second.folder).toBe(`${first.folder} (2)`);
  } finally {
    vi.useRealTimers();
  }
});

test("symlinks are listed and never followed", async () => {
  await put("outside/secret.md", "secret", base);
  await put("a.md", "a");
  await symlink(path.join(base, "outside"), path.join(vault, "Linked folder"));
  await symlink(path.join(base, "outside/secret.md"), path.join(vault, "Linked.md"));

  const id = await backUp();
  const { store, vaultId } = await open();
  const { contents } = await describeBackup(store, vaultId, id);
  expect(contents).toMatchObject({ files: 1, folders: 0, excluded: { symlinks: 2, symlinkPaths: ["Linked folder", "Linked.md"] } });
  await expect(stat(await objectOf("secret"))).rejects.toThrow("ENOENT");
});

test("an empty vault is refused", async () => {
  await mkdir(path.join(vault, ".obsidian"));
  await expect(backUp()).rejects.toMatchObject({ statusCode: 422 });
  expect(await backupIds()).toEqual([]);
});

test.skipIf(!canDenyReads)("a file or folder that cannot be read fails the backup and is named", async () => {
  await put("Open.md", "a");
  const file = await put("Closed/Sealed.md", "b");
  const before = await listing(vault, true);
  for (const target of [file, path.dirname(file)]) {
    const { mode } = await stat(target);
    await chmod(target, 0);
    await expect(backUp()).rejects.toMatchObject({
      statusCode: 422,
      message: expect.stringContaining(`"${path.relative(vault, target)}"`),
    });
    await chmod(target, mode);
  }
  expect(await listing(vault, true)).toEqual(before);
  expect(await backupIds()).toEqual([]);
});

/** Runs `write` each time the backup is about to publish an object, so in the middle of its reads. */
function whileStoring(write: (stored: number) => Promise<void>): void {
  let stored = 0;
  vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
    if (String(to).includes(`${path.sep}objects${path.sep}`)) await write(++stored);
    return rename(from, to);
  });
}

test("a write during the backup gives a backup of the vault after it, never a mix", async () => {
  for (const name of ["a", "b", "c", "d", "e", "f"]) await put(`${name}.md`, `old ${name}`);
  whileStoring(async stored => {
    if (stored !== 4) return;
    // Same sizes, so only times tell them apart.
    await put("a.md", "new a");
    await put("f.md", "new f");
    await rm(path.join(vault, "b.md"));
    await put("Late/g.md", "new g");
  });
  const id = await backUp();
  vi.restoreAllMocks();

  const { folder } = await recover(id);
  expect(await listing(path.join(location, folder), false)).toEqual(await listing(vault, false));
});

test("a vault that never holds still fails the backup and leaves none", async () => {
  await put("a.md", "0");
  let writes = 0;
  whileStoring(async () => void await put("a.md", String(++writes)));
  await expect(backUp()).rejects.toMatchObject({ statusCode: 503, message: expect.stringContaining("kept changing") });
  expect(await backupIds()).toEqual([]);
});

test("a disk that returns other bytes than were written gives no backup", async () => {
  await put("a.md", "first");
  const earlier = await backUp();
  await put("a.md", "second");
  const realOpen = fs.open;
  vi.spyOn(fs, "open").mockImplementation(async (file, flags, mode) => {
    const handle = await realOpen(file, flags, mode);
    if (flags === "wx" && String(file).includes(`${path.sep}objects${path.sep}`)) {
      const write = handle.writeFile.bind(handle);
      handle.writeFile = async (data) => write(Buffer.from(data as Buffer).fill(0));
    }
    return handle;
  });
  await expect(backUp()).rejects.toThrow("other bytes");
  vi.mocked(fs.open).mockRestore();
  expect(await backupIds()).toEqual([earlier]);
  expect(await check(earlier)).toMatchObject({ result: "verified" });
});

describe("a damaged backup", () => {
  const damages: [string, (abs: string) => Promise<void>][] = [
    ["one byte changed", async abs => void await writeFile(abs, "good Bytes")],
    ["cut short", abs => truncate(abs, 4)],
    ["missing", abs => rm(abs)],
  ];
  test.each(damages)("with an object %s is refused by name and healed by a new backup", async (_name, damage) => {
    await put("Folder/a.md", "good bytes");
    await put("b.md", "other");
    const id = await backUp();
    const before = await listing(vault, true);
    await damage(await objectOf("good bytes"));

    expect(await check(id)).toMatchObject({ result: "damaged", damagedFiles: 1, damagedPaths: ["Folder/a.md"] });
    const { store, vaultId } = await open();
    expect((await describeBackup(store, vaultId, id)).check).toMatchObject({ result: "damaged" });
    await expect(recover(id)).rejects.toMatchObject({ statusCode: 422, message: expect.stringContaining("Folder/a.md") });
    expect(await recoveredFolders()).toEqual([]);

    const healing = await backUp();
    expect(await check(healing)).toMatchObject({ result: "verified" });
    expect(await check(id)).toMatchObject({ result: "verified", damagedPaths: [] });
    expect(await listing(vault, true)).toEqual(before);
  });

  test("with an inventory cut short or edited is listed as damaged and refused, and the others still work", async () => {
    await put("a.md", "a");
    const cut = await backUp();
    const edited = await backUp();
    const good = await backUp();
    const { store, vaultId } = await open();
    const { size } = await stat(await inventoryOf(cut));
    await truncate(await inventoryOf(cut), size - 10);
    const text = await readFile(await inventoryOf(edited), "utf8");
    await writeFile(await inventoryOf(edited), text.replace('"a.md"', '"b.md"'));

    expect(await describeBackup(store, vaultId, cut)).toMatchObject({ contents: null, check: { result: "damaged" } });
    expect(await describeBackup(store, vaultId, good)).toMatchObject({ contents: { files: 1 }, check: { result: "verified" } });
    for (const id of [cut, edited]) {
      expect(await check(id)).toMatchObject({ result: "damaged", damagedFiles: 0 });
      await expect(recover(id)).rejects.toMatchObject({ statusCode: 422 });
    }
    expect(await recoveredFolders()).toEqual([]);
    expect((await recover(good)).files).toBe(1);
  });

  test("whose inventory points out of the folder is refused even when its checksum fits", async () => {
    await put("a.md", "a");
    const id = await backUp();
    for (const bad of ["../escaped.md", "/escaped.md", "x/../../escaped.md", ".hidden", "a//b", "a\0b", "Missing folder/a.md"]) {
      const forged = await forgeInventory(id, inventory => { inventory.files[0]!.path = bad; });
      await expect(recover(forged)).rejects.toMatchObject({ statusCode: 422 });
    }
    // The forging itself is sound: a harmless other name is accepted.
    const renamed = await forgeInventory(id, inventory => { inventory.files[0]!.path = "b.md"; });
    expect((await recover(renamed)).files).toBe(1);
    expect(await readdir(base)).toEqual(["My Vault", "location"]);
    expect(await recoveredFolders()).toHaveLength(1);
  });
});

test("a name the backup disk cannot hold fails the recovery and is named", async () => {
  await put("a.md", "a");
  const id = await backUp();
  const forged = await forgeInventory(id, inventory => { inventory.files[0]!.path = "x".repeat(300); });
  await expect(recover(forged)).rejects.toMatchObject({ statusCode: 422, message: expect.stringContaining("cannot hold the name") });

  await put("A.md", "A");
  const both = await backUp();
  // A disk that ignores case, as Windows drives do.
  const realOpen = fs.open;
  vi.spyOn(fs, "open").mockImplementation((file, flags, mode) =>
    realOpen(flags === "wx" && String(file).includes("UNFINISHED") ? String(file).replace(/A\.md$/, "a.md") : file, flags, mode));
  await expect(recover(both)).rejects.toMatchObject({ statusCode: 422, message: expect.stringMatching(/"[aA]\.md" for the same name/) });
  expect(await recoveredFolders()).toEqual([]);
});

test("a backup made for a reason this version does not know is listed, verified and recovered", async () => {
  await put("a.md", "a");
  const id = await forgeInventory(await backUp(), inventory => { inventory.reason = "before-something-new"; });
  const { store, vaultId } = await open();
  expect((await describeBackup(store, vaultId, id)).contents).toMatchObject({ reason: "other", files: 1 });
  expect(await check(id)).toMatchObject({ result: "verified" });
  expect(await recover(id)).toMatchObject({ files: 1 });
  // The name it was given is still there for a version that knows it.
  expect(await readdir(path.join(store, "backups"))).not.toContain(`${id}.summary.json`);
});

test("a summary that is missing or unreadable is made again", async () => {
  await put("a.md", "a");
  const id = await backUp();
  const { store, vaultId } = await open();
  const expected = await describeBackup(store, vaultId, id);
  const summary = path.join(store, "backups", `${id}.summary.json`);
  for (const spoil of [() => rm(summary), () => writeFile(summary, "{")]) {
    await spoil();
    expect(await describeBackup(store, vaultId, id)).toEqual(expected);
    expect(JSON.parse(await readFile(summary, "utf8"))).toMatchObject({ contents: { files: 1 } });
  }
});

/** Runs the real code in another process, up to `pauseAt`, and kills it there. */
async function killAt(pauseAt: string, backupId = ""): Promise<void> {
  const child = fork(childFile, {
    cwd: serverFolder,
    execArgv: ["--import", "tsx"],
    env: { ...process.env, PAUSE_AT: pauseAt, BACKUP_ID: backupId },
  });
  const [message] = await once(child, "message");
  expect(message).toBe("paused");
  child.kill("SIGKILL");
  expect(await once(child, "exit")).toEqual([null, "SIGKILL"]);
}

describe("killed by the system", { timeout: 60_000 }, () => {
  test.each(["objects", "inventory"])("a backup stopped at its %s leaves the earlier one and the vault as they were", async pauseAt => {
    for (let i = 0; i < 6; i++) await put(`${i}.md`, `old ${i}`);
    const earlier = await backUp();
    for (let i = 0; i < 6; i++) await put(`${i}.md`, `new ${i}`);
    const before = await listing(vault, true);

    await killAt(pauseAt);

    expect(await listing(vault, true)).toEqual(before);
    expect(await backupIds()).toEqual([earlier]);
    expect(await check(earlier)).toMatchObject({ result: "verified" });
    const next = await backUp();
    expect(await check(next)).toMatchObject({ result: "verified" });
    expect(await backupIds()).toEqual([next, earlier]);
  });

  test.each(["recovery-files", "recovery-name"])("a recovery stopped at %s never has a finished name", async pauseAt => {
    for (let i = 0; i < 6; i++) await put(`${i}.md`, `text ${i}`);
    const id = await backUp();
    const before = await listing(vault, true);

    await killAt(pauseAt, id);

    expect(await listing(vault, true)).toEqual(before);
    expect(await recoveredFolders()).toEqual([expect.stringMatching(/^UNFINISHED /)]);
    expect(await check(id)).toMatchObject({ result: "verified" });
    const { folder } = await recover(id);
    expect(await listing(path.join(location, folder), false)).toEqual(await listing(vault, false));
  });

  test("a new process recovers a backup whose vault is gone", async () => {
    await put("Folder/a.md", "a");
    const expected = await listing(vault, false);
    const id = await backUp();
    await rm(vault, { recursive: true });

    const child = fork(childFile, { cwd: serverFolder, execArgv: ["--import", "tsx"], env: { ...process.env, BACKUP_ID: id } });
    const [recovery] = await once(child, "message");
    expect(await listing(path.join(location, recovery.folder), false)).toEqual(expected);
  });
});

test("the backups of a missing vault are found by the path it was configured or really had", async () => {
  await put("a.md", "a");
  const alias = path.join(base, "alias");
  await symlink(vault, alias);
  process.env.NOTES_VAULT_DIR = alias;
  const id = await backUp();
  await rm(vault, { recursive: true });
  for (const configured of [alias, vault]) {
    process.env.NOTES_VAULT_DIR = configured;
    expect((await resolveBackupContext()).root).toBeNull();
    expect(await backupIds()).toEqual([id]);
  }
  process.env.NOTES_VAULT_DIR = path.join(base, "another");
  expect(await resolveBackupContext()).toMatchObject({ vaultId: null, store: null });
});

describe("the location", () => {
  const stateOf = async (dir: string) => {
    process.env.NOTES_BACKUP_DIR = dir;
    return (await resolveBackupContext()).location.state;
  };

  test("is refused when it is missing, relative, a file, or overlaps the vault or the public folder", async () => {
    await put("a.md", "a");
    await put("Inner/b.md", "b");
    const file = await put("file", "x", base);
    await symlink(vault, path.join(base, "link to vault"));
    const publicDir = path.join(base, "public");
    await mkdir(path.join(publicDir, "inside"), { recursive: true });
    vi.spyOn(serverConfig, "publicDir", "get").mockReturnValue(publicDir);
    const before = await listing(base, true);

    expect(await stateOf("  ")).toBe("unset");
    for (const dir of [
      path.join(base, "missing"), "relative", file, vault, path.join(vault, "Inner"),
      path.join(base, "link to vault"), base, publicDir, path.join(publicDir, "inside"),
    ]) {
      expect([dir, await stateOf(dir)]).toEqual([dir, "unusable"]);
    }
    expect(await listing(base, true)).toEqual(before);
    expect(await stateOf(location)).toBe("ready");
  });

  test("may hold the vault when that vault is a recovered copy", async () => {
    await put("a.md", "a");
    const { folder } = await recover(await backUp());
    process.env.NOTES_VAULT_DIR = path.join(location, folder);
    expect((await resolveBackupContext()).location.state).toBe("ready");
    expect(await check(await backUp())).toMatchObject({ result: "verified" });

    process.env.NOTES_VAULT_DIR = path.join(location, "vaults");
    expect((await resolveBackupContext()).location.state).toBe("unusable");
  });
});
