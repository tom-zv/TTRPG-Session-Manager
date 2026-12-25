import fs, {
  appendFile,
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  truncate,
  utimes,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { historyOf, newVersionId, type LogEntry } from "./format.js";
import { vaultIdentity } from "../vaultStore.js";
import { sha256Of } from "../vaultBackup/format.js";
import { objectPath } from "../vaultBackup/objects.js";
import {
  cleanUp,
  keepVersion,
  listVersions,
  readVersion,
  recordMoves,
  resolveVersionPlace,
  type KeepVersionResult,
  type ListVersionsResult,
  type NoteVersion,
  type ReadVersionResult,
  type VersionPlace,
} from "./versionStore.js";

const canDenyReads = typeof process.getuid === "function" && process.getuid() !== 0;

let tempRoot: string;
let vaultDir: string;
let backupDir: string;
let vaultId: string;
let place: VersionPlace;
let savedEnv: Record<string, string | undefined>;

const versionsDirOf = () => path.join(backupDir, "vaults", vaultId, "versions");
const logFileOf = (day: string) => path.join(versionsDirOf(), "log", `${day}.jsonl`);
const versionObjectOf = (bytes: Buffer) => objectPath(versionsDirOf(), sha256Of(bytes));

function asKept(result: KeepVersionResult): NoteVersion {
  if (result.status !== "kept") throw new Error(`Expected kept, got ${JSON.stringify(result)}`);
  return result.version;
}

function asListed(result: ListVersionsResult): NoteVersion[] {
  if (result.status !== "ok") throw new Error(`Expected ok list, got ${JSON.stringify(result)}`);
  return result.versions;
}

function asReadOk(result: ReadVersionResult): { bytes: Buffer; version: NoteVersion } {
  if (result.status !== "ok") throw new Error(`Expected ok read, got ${JSON.stringify(result)}`);
  return result;
}

async function totalBytesUnder(dir: string): Promise<number> {
  let total = 0;
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) total += await totalBytesUnder(abs);
    else if (entry.isFile()) total += (await lstat(abs)).size;
  }
  return total;
}

beforeEach(async () => {
  const { NOTES_VAULT_DIR, NOTES_BACKUP_DIR } = process.env;
  savedEnv = { NOTES_VAULT_DIR, NOTES_BACKUP_DIR };
  tempRoot = await fs.realpath(await mkdtemp(path.join(os.tmpdir(), "note-versions-")));
  vaultDir = path.join(tempRoot, "vault");
  backupDir = path.join(tempRoot, "backup");
  await mkdir(vaultDir);
  await mkdir(backupDir);
  vaultId = vaultIdentity(vaultDir);
  place = { state: "ready", base: backupDir, vaultId };
  process.env.NOTES_VAULT_DIR = vaultDir;
  process.env.NOTES_BACKUP_DIR = backupDir;
});

afterEach(async () => {
  vi.restoreAllMocks();
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await rm(tempRoot, { recursive: true, force: true });
});

describe("location and layout", () => {
  test("unset or unusable location keeps nothing, tells the caller, and never creates the backup folder", async () => {
    process.env.NOTES_BACKUP_DIR = "";
    const unset = await resolveVersionPlace();
    expect(unset.state).toBe("unset");
    expect(
      await keepVersion(unset, {
        path: "Session.md",
        bytes: Buffer.from("hello"),
        reason: "save",
        replacedAppText: false,
      }),
    ).toMatchObject({ status: "unavailable", state: "unset" });
    expect(await listVersions(unset, "Session.md")).toMatchObject({
      status: "unavailable",
      state: "unset",
    });
    expect(await recordMoves(unset, [{ from: "a.md", to: "b.md" }])).toMatchObject({
      status: "unavailable",
      state: "unset",
    });
    expect(await cleanUp(unset)).toMatchObject({ status: "unavailable", state: "unset" });

    const missingBackup = path.join(tempRoot, "unplugged-drive");
    process.env.NOTES_BACKUP_DIR = missingBackup;
    const unusable = await resolveVersionPlace();
    expect(unusable.state).toBe("unusable");

    // Even a caller passing a missing folder directly as `ready` never creates it.
    const directMissing: VersionPlace = { state: "ready", base: missingBackup, vaultId };
    expect(
      await keepVersion(directMissing, {
        path: "Session.md",
        bytes: Buffer.from("hello"),
        reason: "save",
        replacedAppText: false,
      }),
    ).toMatchObject({ status: "unavailable", state: "unusable" });
    await expect(stat(missingBackup)).rejects.toThrow("ENOENT");
  });

  test("stores objects and logs under versions/ apart from vault backups", async () => {
    const backupObj = path.join(backupDir, "vaults", vaultId, "objects", "aa", "a".repeat(64));
    await mkdir(path.dirname(backupObj), { recursive: true });
    await writeFile(backupObj, "backup data");
    const oldTime = new Date("2026-01-01T00:00:00.000Z");
    await utimes(backupObj, oldTime, oldTime);

    const resolved = await resolveVersionPlace();
    expect(resolved).toEqual(place);

    const kept = await keepVersion(resolved, {
      path: "Session.md",
      bytes: Buffer.from("old text"),
      reason: "save",
      replacedAppText: false,
      now: new Date("2026-01-01T12:00:00.000Z"),
    });
    expect(kept.status).toBe("kept");
    expect(await stat(logFileOf("2026-01-01"))).toBeTruthy();
    expect(await stat(versionObjectOf(Buffer.from("old text")))).toBeTruthy();

    const cleaned = await cleanUp(resolved, new Date("2026-03-01T00:00:00.000Z"));
    expect(cleaned).toEqual({
      status: "ok",
      removedLogFiles: 1,
      removedObjects: 1,
      objectsSkipped: false,
    });
    // The backup's own objects folder was never touched.
    expect(await readFile(backupObj, "utf8")).toBe("backup data");
  });
});

describe("keepVersion and readVersion", () => {
  test("preserves exact bytes for BOM, CRLF, invalid UTF-8, empty and multi-chunk payloads", async () => {
    const cases: [string, Buffer][] = [
      ["bom-crlf.md", Buffer.from("\uFEFF# Heading\r\nLine two\r\n", "utf8")],
      ["invalid-utf8.md", Buffer.from([0x23, 0x20, 0xff, 0xfe, 0xc3, 0x28, 0x00])],
      ["empty.md", Buffer.alloc(0)],
      [
        "large.md",
        Buffer.concat([Buffer.from("head-"), Buffer.alloc(300 * 1024, 0x61), Buffer.from("-tail")]),
      ],
    ];

    for (const [notePath, bytes] of cases) {
      const version = asKept(
        await keepVersion(place, {
          path: notePath,
          bytes,
          reason: "save",
          replacedAppText: false,
          now: new Date("2026-06-01T10:00:00.000Z"),
        }),
      );
      const read = asReadOk(await readVersion(place, notePath, version.id));
      expect(read.bytes.equals(bytes)).toBe(true);
      expect(read.version.size).toBe(bytes.length);
      expect(read.version.hash).toBe(sha256Of(bytes));
    }
  });

  test("skips unchanged bytes and enforces the 5-minute rule only for replacedAppText autosaves", async () => {
    const t0 = new Date("2026-06-01T10:00:00.000Z");
    const first = asKept(
      await keepVersion(place, {
        path: "Note.md",
        bytes: Buffer.from("v1"),
        reason: "autosave",
        replacedAppText: false,
        now: t0,
      }),
    );

    // Identical bytes are always skipped, even for an explicit save.
    const dup = await keepVersion(place, {
      path: "Note.md",
      bytes: Buffer.from("v1"),
      reason: "save",
      replacedAppText: false,
      now: new Date(t0.getTime() + 600_000),
    });
    expect(dup).toEqual({ status: "skipped", why: "unchanged", latestId: first.id });

    // Autosave replacing own autosave younger than 5 minutes (4m 59.999s) is skipped.
    const throttled = await keepVersion(place, {
      path: "Note.md",
      bytes: Buffer.from("v2"),
      reason: "autosave",
      replacedAppText: true,
      now: new Date(t0.getTime() + 5 * 60 * 1000 - 1),
    });
    expect(throttled).toEqual({ status: "skipped", why: "autosave-interval", latestId: first.id });

    // At exactly 5 minutes, autosave is kept.
    asKept(
      await keepVersion(place, {
        path: "Note.md",
        bytes: Buffer.from("v2"),
        reason: "autosave",
        replacedAppText: true,
        now: new Date(t0.getTime() + 5 * 60 * 1000),
      }),
    );

    // Bytes from outside the app (replacedAppText: false) are kept even 10 seconds later.
    asKept(
      await keepVersion(place, {
        path: "Note.md",
        bytes: Buffer.from("from obsidian"),
        reason: "autosave",
        replacedAppText: false,
        now: new Date(t0.getTime() + 5 * 60 * 1000 + 10_000),
      }),
    );

    // Non-autosave reasons are kept even within 5 minutes and with replacedAppText: true.
    let tick = t0.getTime() + 5 * 60 * 1000 + 20_000;
    for (const reason of ["save", "cue", "restore", "before-change"] as const) {
      asKept(
        await keepVersion(place, {
          path: "Note.md",
          bytes: Buffer.from(`after ${reason}`),
          reason,
          replacedAppText: true,
          now: new Date((tick += 1000)),
        }),
      );
    }

    const listed = asListed(await listVersions(place, "Note.md"));
    expect(listed.map(v => v.reason)).toEqual([
      "before-change",
      "restore",
      "cue",
      "save",
      "autosave",
      "autosave",
      "autosave",
    ]);
  });

  test("simulated two-hour session saving a 50 KB note every 10 seconds keeps 25 versions", async () => {
    const startMs = Date.parse("2026-06-10T18:00:00.000Z");
    const noteBytes = 50 * 1024; // 51,200 bytes exact
    const padding = "x".repeat(noteBytes - 8);
    const totalSaves = 721; // 00:00:00 through 02:00:00 inclusive, every 10 s
    let keptCount = 0;

    for (let i = 0; i < totalSaves; i++) {
      const text = `${String(i).padStart(6, "0")}\n${padding}\n`;
      const buf = Buffer.from(text, "utf8");
      expect(buf.length).toBe(noteBytes);
      const res = await keepVersion(place, {
        path: "Campaign/Session 14.md",
        bytes: buf,
        reason: "autosave",
        replacedAppText: i > 0,
        now: new Date(startMs + i * 10_000),
      });
      if (res.status === "kept") keptCount++;
    }

    expect(keptCount).toBe(25);
    const listed = asListed(await listVersions(place, "Campaign/Session 14.md"));
    expect(listed).toHaveLength(25);

    const objectBytes = await totalBytesUnder(path.join(versionsDirOf(), "objects"));
    const logBytes = await totalBytesUnder(path.join(versionsDirOf(), "log"));
    expect(objectBytes).toBe(25 * noteBytes);
    expect(logBytes).toBeGreaterThan(0);
    expect(logBytes).toBeLessThan(10 * 1024);

    // Oldest (pre-session text) and newest kept versions both read back exact bytes.
    const oldest = listed.at(-1)!;
    const newest = listed[0]!;
    const readOldest = asReadOk(await readVersion(place, "Campaign/Session 14.md", oldest.id));
    const readNewest = asReadOk(await readVersion(place, "Campaign/Session 14.md", newest.id));
    expect(readOldest.bytes.toString("utf8").startsWith("000000\n")).toBe(true);
    expect(readNewest.bytes.toString("utf8").startsWith("000720\n")).toBe(true);
  });

  test("skips a cut-off or unreadable log line and starts a later append on a new line", async () => {
    const day = "2026-06-02";
    const t0 = new Date(`${day}T10:00:00.000Z`);
    const v1 = asKept(
      await keepVersion(place, {
        path: "Note.md",
        bytes: Buffer.from("one"),
        reason: "save",
        replacedAppText: false,
        now: t0,
      }),
    );

    // Append an unreadable line and a cut-off line with no trailing newline (crash mid-write).
    const logPath = logFileOf(day);
    await appendFile(logPath, '{"id":"bad-id","at":"2026-06-02T10:01:00.000Z"}\n', "utf8");
    await appendFile(
      logPath,
      '{"id":"20260602T100200000Z-0123456789abcdef","at":"2026-06-02',
      "utf8",
    );

    expect(asListed(await listVersions(place, "Note.md"))).toHaveLength(1);

    const v2 = asKept(
      await keepVersion(place, {
        path: "Note.md",
        bytes: Buffer.from("two"),
        reason: "save",
        replacedAppText: false,
        now: new Date(`${day}T10:05:00.000Z`),
      }),
    );

    expect(asListed(await listVersions(place, "Note.md")).map(v => v.id)).toEqual([v2.id, v1.id]);
  });

  test("reports damaged or missing objects, validates opaque IDs, requires history ownership, and heals on rewrite", async () => {
    const t0 = new Date("2026-06-03T10:00:00.000Z");
    const a1 = asKept(
      await keepVersion(place, {
        path: "Alpha.md",
        bytes: Buffer.from("alpha bytes"),
        reason: "save",
        replacedAppText: false,
        now: t0,
      }),
    );
    const b1 = asKept(
      await keepVersion(place, {
        path: "Beta.md",
        bytes: Buffer.from("beta bytes"),
        reason: "save",
        replacedAppText: false,
        now: new Date(t0.getTime() + 1000),
      }),
    );

    // Invalid IDs are rejected before touching the store.
    for (const badId of ["", "../objects/aa/bb", "a/b", "20260603T100000000Z-nothex!", "x\0y"]) {
      expect(await readVersion(place, "Alpha.md", badId)).toEqual({ status: "invalid-id" });
    }

    // Valid ID belonging to a different note is refused.
    expect(await readVersion(place, "Alpha.md", b1.id)).toEqual({ status: "not-found" });

    // One byte flipped -> damaged.
    const alphaObj = versionObjectOf(Buffer.from("alpha bytes"));
    await writeFile(alphaObj, "Alpha bytes");
    expect(await readVersion(place, "Alpha.md", a1.id)).toMatchObject({ status: "damaged" });

    // Truncated -> damaged.
    await truncate(alphaObj, 3);
    expect(await readVersion(place, "Alpha.md", a1.id)).toMatchObject({ status: "damaged" });

    // Saving the same bytes elsewhere heals the shared object.
    asKept(
      await keepVersion(place, {
        path: "Gamma.md",
        bytes: Buffer.from("alpha bytes"),
        reason: "save",
        replacedAppText: false,
        now: new Date(t0.getTime() + 2000),
      }),
    );
    expect(asReadOk(await readVersion(place, "Alpha.md", a1.id)).bytes.toString("utf8")).toBe(
      "alpha bytes",
    );

    // Removed -> missing.
    await rm(alphaObj);
    expect(await readVersion(place, "Alpha.md", a1.id)).toMatchObject({ status: "missing" });
  });

  test("refuses to write a log line when the disk corrupts or rejects the object (ENOSPC)", async () => {
    // 1. Injected ENOSPC during object write leaves no log line and no temp file.
    const realOpen = fs.open;
    vi.spyOn(fs, "open").mockImplementation(async (file, flags, mode) => {
      if (flags === "wx" && String(file).includes(`${path.sep}objects${path.sep}`)) {
        throw Object.assign(new Error("no space left on device"), { code: "ENOSPC" });
      }
      return realOpen(file, flags, mode);
    });

    await expect(
      keepVersion(place, {
        path: "Full.md",
        bytes: Buffer.from("should fail"),
        reason: "save",
        replacedAppText: false,
        now: new Date("2026-06-04T10:00:00.000Z"),
      }),
    ).rejects.toMatchObject({ code: "ENOSPC" });

    vi.restoreAllMocks();
    expect(await listVersions(place, "Full.md")).toEqual({ status: "ok", versions: [] });

    // 2. Disk returning different bytes on read-back leaves no log line.
    const openAgain = fs.open;
    vi.spyOn(fs, "open").mockImplementation(async (file, flags, mode) => {
      const handle = await openAgain(file, flags, mode);
      if (flags === "wx" && String(file).includes(`${path.sep}objects${path.sep}`)) {
        const origWrite = handle.writeFile.bind(handle);
        handle.writeFile = async data => origWrite(Buffer.from(data as Buffer).fill(0));
      }
      return handle;
    });

    await expect(
      keepVersion(place, {
        path: "Corrupt.md",
        bytes: Buffer.from("should not verify"),
        reason: "save",
        replacedAppText: false,
        now: new Date("2026-06-04T10:01:00.000Z"),
      }),
    ).rejects.toThrow("other bytes");

    vi.restoreAllMocks();
    expect(await listVersions(place, "Corrupt.md")).toEqual({ status: "ok", versions: [] });

    // 3. ENOSPC during log append fails, but object is already verified on disk and later writes recover.
    const openForLog = fs.open;
    vi.spyOn(fs, "open").mockImplementation(async (file, flags, mode) => {
      const handle = await openForLog(file, flags, mode);
      if (String(file).endsWith(".jsonl")) {
        handle.write = async () => {
          throw Object.assign(new Error("no space left on device"), { code: "ENOSPC" });
        };
      }
      return handle;
    });

    await expect(
      keepVersion(place, {
        path: "LogFull.md",
        bytes: Buffer.from("object already on disk"),
        reason: "save",
        replacedAppText: false,
        now: new Date("2026-06-04T10:02:00.000Z"),
      }),
    ).rejects.toMatchObject({ code: "ENOSPC" });

    vi.restoreAllMocks();
    expect(await stat(versionObjectOf(Buffer.from("object already on disk")))).toBeTruthy();
    expect(asListed(await listVersions(place, "LogFull.md"))).toEqual([]);
  });

  test("rejects invalid note paths and move paths", async () => {
    await expect(
      keepVersion(place, {
        path: "../escape.md",
        bytes: Buffer.from("x"),
        reason: "save",
        replacedAppText: false,
      }),
    ).rejects.toMatchObject({ statusCode: 400 });
    await expect(listVersions(place, ".hidden.md")).rejects.toMatchObject({ statusCode: 400 });
    await expect(recordMoves(place, [{ from: "a.md", to: "../b.md" }])).rejects.toMatchObject({
      statusCode: 400,
    });
    expect(await recordMoves(place, [{ from: "a.md", to: "a.md" }])).toEqual({ status: "skipped" });
  });
});

describe("moves", () => {
  const save = async (notePath: string, text: string, iso: string) =>
    asKept(
      await keepVersion(place, {
        path: notePath,
        bytes: Buffer.from(text),
        reason: "save",
        replacedAppText: false,
        now: new Date(iso),
      }),
    );

  const versionsOf = async (notePath: string) => asListed(await listVersions(place, notePath));

  test("follows a chain of renames and keeps a reused name from inheriting old history", async () => {
    const v1 = await save("One.md", "v1", "2026-06-05T10:00:00.000Z");
    await recordMoves(
      place,
      [{ from: "One.md", to: "Two.md" }],
      new Date("2026-06-05T10:01:00.000Z"),
    );
    const v2 = await save("Two.md", "v2", "2026-06-05T10:02:00.000Z");
    await recordMoves(
      place,
      [{ from: "Two.md", to: "Three.md" }],
      new Date("2026-06-05T10:03:00.000Z"),
    );
    const v3 = await save("Three.md", "v3", "2026-06-05T10:04:00.000Z");

    // Brand new note created under the old name "One.md".
    const freshOne = await save("One.md", "new one", "2026-06-05T10:05:00.000Z");

    expect((await versionsOf("Three.md")).map(v => v.id)).toEqual([v3.id, v2.id, v1.id]);
    expect((await versionsOf("One.md")).map(v => v.id)).toEqual([freshOne.id]);
    expect((await versionsOf("Two.md")).map(v => v.id)).toEqual([]);

    // Old version IDs belong to Three.md, not to the new One.md.
    expect(asReadOk(await readVersion(place, "Three.md", v1.id)).bytes.toString("utf8")).toBe("v1");
    expect(await readVersion(place, "One.md", v1.id)).toEqual({ status: "not-found" });

    // Unchanged check and autosave throttle follow moves backwards too.
    expect(
      await keepVersion(place, {
        path: "Three.md",
        bytes: Buffer.from("v3"),
        reason: "save",
        replacedAppText: false,
        now: new Date("2026-06-05T10:06:00.000Z"),
      }),
    ).toEqual({ status: "skipped", why: "unchanged", latestId: v3.id });
  });

  test("traces two notes swapping names both simultaneously and via a temporary name", async () => {
    // Simultaneous swap
    const a1 = await save("A.md", "a-before", "2026-06-06T10:00:00.000Z");
    const b1 = await save("B.md", "b-before", "2026-06-06T10:01:00.000Z");
    await recordMoves(
      place,
      [
        { from: "A.md", to: "B.md" },
        { from: "B.md", to: "A.md" },
      ],
      new Date("2026-06-06T10:02:00.000Z"),
    );
    const a2 = await save("A.md", "was-b-now-a", "2026-06-06T10:03:00.000Z");
    const b2 = await save("B.md", "was-a-now-b", "2026-06-06T10:04:00.000Z");

    expect((await versionsOf("A.md")).map(v => v.id)).toEqual([a2.id, b1.id]);
    expect((await versionsOf("B.md")).map(v => v.id)).toEqual([b2.id, a1.id]);

    // Three-step swap via a temporary name
    const x1 = await save("X.md", "x-before", "2026-06-06T11:00:00.000Z");
    const y1 = await save("Y.md", "y-before", "2026-06-06T11:01:00.000Z");
    await recordMoves(
      place,
      [{ from: "X.md", to: "Tmp.md" }],
      new Date("2026-06-06T11:02:00.000Z"),
    );
    await recordMoves(
      place,
      [{ from: "Y.md", to: "X.md" }],
      new Date("2026-06-06T11:03:00.000Z"),
    );
    await recordMoves(
      place,
      [{ from: "Tmp.md", to: "Y.md" }],
      new Date("2026-06-06T11:04:00.000Z"),
    );
    const x2 = await save("X.md", "was-y-now-x", "2026-06-06T11:05:00.000Z");
    const y2 = await save("Y.md", "was-x-now-y", "2026-06-06T11:06:00.000Z");

    expect((await versionsOf("X.md")).map(v => v.id)).toEqual([x2.id, y1.id]);
    expect((await versionsOf("Y.md")).map(v => v.id)).toEqual([y2.id, x1.id]);
  });

  test("follows folder moves (prefix and per-file) and isolates a new note in the old folder", async () => {
    const v1 = await save("Act 1/Town/Inn.md", "inn v1", "2026-06-07T10:00:00.000Z");
    await recordMoves(
      place,
      [{ from: "Act 1", to: "Archive/Act 1" }],
      new Date("2026-06-07T10:01:00.000Z"),
    );
    const v2 = await save("Archive/Act 1/Town/Inn.md", "inn v2", "2026-06-07T10:02:00.000Z");
    const newInOld = await save("Act 1/Town/Inn.md", "new inn", "2026-06-07T10:03:00.000Z");

    expect((await versionsOf("Archive/Act 1/Town/Inn.md")).map(v => v.id)).toEqual([v2.id, v1.id]);
    expect((await versionsOf("Act 1/Town/Inn.md")).map(v => v.id)).toEqual([newInOld.id]);

    // Per-file folder move batch (the form step 06 records from Obsidian CLI moves).
    const s1 = await save("NPCs/Captain.md", "cap v1", "2026-06-07T11:00:00.000Z");
    const s2 = await save("NPCs/Mate.md", "mate v1", "2026-06-07T11:00:30.000Z");
    await recordMoves(
      place,
      [
        { from: "NPCs/Captain.md", to: "Crew/Captain.md" },
        { from: "NPCs/Mate.md", to: "Crew/Mate.md" },
      ],
      new Date("2026-06-07T11:01:00.000Z"),
    );
    const s3 = await save("Crew/Captain.md", "cap v2", "2026-06-07T11:02:00.000Z");
    expect((await versionsOf("Crew/Captain.md")).map(v => v.id)).toEqual([s3.id, s1.id]);
    expect((await versionsOf("Crew/Mate.md")).map(v => v.id)).toEqual([s2.id]);
    expect((await versionsOf("NPCs/Captain.md")).map(v => v.id)).toEqual([]);
  });
});

describe("cleanUp", () => {
  test("enforces exact 30-day UTC day boundaries, 1-day object grace, and shared objects", async () => {
    const shared = Buffer.from("shared bytes");
    const expiredOnly = Buffer.from("expired only");
    const recentUnreferenced = Buffer.from("recent orphan");

    // Saved on 2026-02-28 (shared + expiredOnly) and 2026-03-01 (shared again on another note).
    await keepVersion(place, {
      path: "Old.md",
      bytes: expiredOnly,
      reason: "save",
      replacedAppText: false,
      now: new Date("2026-02-28T23:59:59.000Z"),
    });
    await keepVersion(place, {
      path: "SharedA.md",
      bytes: shared,
      reason: "save",
      replacedAppText: false,
      now: new Date("2026-02-28T12:00:00.000Z"),
    });
    await keepVersion(place, {
      path: "SharedB.md",
      bytes: shared,
      reason: "save",
      replacedAppText: false,
      now: new Date("2026-03-01T12:00:00.000Z"),
    });

    // Place a recent (< 1 day old) unreferenced object as if another process is about to log it.
    const orphanPath = versionObjectOf(recentUnreferenced);
    await mkdir(path.dirname(orphanPath), { recursive: true });
    await writeFile(orphanPath, recentUnreferenced);
    const orphanTime = new Date("2026-03-30T12:00:00.000Z");
    await utimes(orphanPath, orphanTime, orphanTime);

    // 1 ms before 2026-02-28's whole day is > 30 days old: nothing removed yet.
    const justBefore = await cleanUp(place, new Date("2026-03-30T23:59:59.999Z"));
    expect(justBefore).toEqual({
      status: "ok",
      removedLogFiles: 0,
      removedObjects: 0,
      objectsSkipped: false,
    });
    expect(await stat(logFileOf("2026-02-28"))).toBeTruthy();

    // At 2026-03-31T00:00:00.000Z, 2026-02-28 is strictly > 30 days old, 2026-03-01 is kept,
    // expiredOnly (> 1 day old) is removed, shared is kept, recentUnreferenced (< 1 day old) is kept.
    const atBoundary = await cleanUp(place, new Date("2026-03-31T00:00:00.000Z"));
    expect(atBoundary).toEqual({
      status: "ok",
      removedLogFiles: 1,
      removedObjects: 1,
      objectsSkipped: false,
    });
    await expect(stat(logFileOf("2026-02-28"))).rejects.toThrow("ENOENT");
    await expect(stat(versionObjectOf(expiredOnly))).rejects.toThrow("ENOENT");
    expect(await stat(logFileOf("2026-03-01"))).toBeTruthy();
    expect(await stat(versionObjectOf(shared))).toBeTruthy();
    expect(await stat(orphanPath)).toBeTruthy();

    // Once orphan is strictly older than 1 day, it is removed too.
    const afterGrace = await cleanUp(place, new Date("2026-03-31T12:00:00.001Z"));
    expect(afterGrace).toEqual({
      status: "ok",
      removedLogFiles: 0,
      removedObjects: 1,
      objectsSkipped: false,
    });
    await expect(stat(orphanPath)).rejects.toThrow("ENOENT");
  });

  test.skipIf(!canDenyReads)("an unreadable remaining log file stops object removal", async () => {
    await keepVersion(place, {
      path: "Old.md",
      bytes: Buffer.from("old bytes"),
      reason: "save",
      replacedAppText: false,
      now: new Date("2026-01-01T12:00:00.000Z"),
    });
    await keepVersion(place, {
      path: "New.md",
      bytes: Buffer.from("new bytes"),
      reason: "save",
      replacedAppText: false,
      now: new Date("2026-02-10T12:00:00.000Z"),
    });

    const activeLog = logFileOf("2026-02-10");
    await chmod(activeLog, 0);
    try {
      const result = await cleanUp(place, new Date("2026-02-15T12:00:00.000Z"));
      expect(result).toEqual({
        status: "ok",
        removedLogFiles: 1,
        removedObjects: 0,
        objectsSkipped: true,
      });
      // Both objects survive because we could not read the remaining log.
      expect(await stat(versionObjectOf(Buffer.from("old bytes")))).toBeTruthy();
      expect(await stat(versionObjectOf(Buffer.from("new bytes")))).toBeTruthy();
    } finally {
      await chmod(activeLog, 0o644);
    }
  });

  test("keeps the text named by a line this server cannot read", async () => {
    const now = new Date();
    const later = new Date(now.getTime() + 3 * 86_400_000);
    const bytes = Buffer.from("from a newer server");
    const { at, ...version } = asKept(await keepVersion(place, { path: "A.md", bytes, reason: "save", replacedAppText: false, now }));
    const file = logFileOf(at.slice(0, 10));
    await writeFile(file, `${JSON.stringify({ at, ...version, reason: "merged" })}\n`);
    expect(await cleanUp(place, later)).toMatchObject({ removedObjects: 0 });
    await writeFile(file, JSON.stringify({ at, hash: version.hash }).slice(0, -1));
    expect(await cleanUp(place, later)).toMatchObject({ removedObjects: 0 });
    await writeFile(file, "\n");
    expect(await cleanUp(place, later)).toMatchObject({ removedObjects: 1 });
  });

  test("never follows symlinks and never leaves versions/", async () => {
    const outsideDir = path.join(tempRoot, "outside");
    const outsideFile = path.join(outsideDir, "precious.txt");
    await mkdir(outsideDir);
    await writeFile(outsideFile, "do not touch");
    const ancient = new Date("2020-01-01T00:00:00.000Z");
    await utimes(outsideFile, ancient, ancient);

    await keepVersion(place, {
      path: "A.md",
      bytes: Buffer.from("keep me"),
      reason: "save",
      replacedAppText: false,
      now: new Date("2026-06-10T12:00:00.000Z"),
    });

    // Place a symlinked object shelf and a symlinked object pointing outside versions/.
    const objectsDir = path.join(versionsDirOf(), "objects");
    await symlink(outsideDir, path.join(objectsDir, "ff"));
    const realShelf = path.join(objectsDir, "ee");
    await mkdir(realShelf, { recursive: true });
    await symlink(outsideFile, path.join(realShelf, `ee${"0".repeat(62)}`));

    const result = await cleanUp(place, new Date("2026-06-15T12:00:00.000Z"));
    expect(result).toMatchObject({ status: "ok", removedObjects: 0 });
    expect(await readFile(outsideFile, "utf8")).toBe("do not touch");

    // A symlinked day log stops object removal and is never unlinked.
    const symlinkLog = logFileOf("2020-01-01");
    await symlink(outsideFile, symlinkLog);
    const withSymLog = await cleanUp(place, new Date("2026-06-15T12:00:00.000Z"));
    expect(withSymLog).toMatchObject({ status: "ok", removedLogFiles: 0, objectsSkipped: true });
    expect(await readFile(outsideFile, "utf8")).toBe("do not touch");
  });

  test("is safe when interrupted between log removal and object removal, and when run twice at once", async () => {
    await keepVersion(place, {
      path: "Old.md",
      bytes: Buffer.from("expired 1"),
      reason: "save",
      replacedAppText: false,
      now: new Date("2026-01-01T10:00:00.000Z"),
    });
    await keepVersion(place, {
      path: "Old2.md",
      bytes: Buffer.from("expired 2"),
      reason: "save",
      replacedAppText: false,
      now: new Date("2026-01-02T10:00:00.000Z"),
    });
    const active = asKept(
      await keepVersion(place, {
        path: "Active.md",
        bytes: Buffer.from("still active"),
        reason: "save",
        replacedAppText: false,
        now: new Date("2026-02-15T10:00:00.000Z"),
      }),
    );

    // Simulate a crash right between step 1 (log removal) and step 2 (object removal).
    const realReaddir = fs.readdir;
    vi.spyOn(fs, "readdir").mockImplementation((async (
      dir: Parameters<typeof fs.readdir>[0],
      opts?: unknown,
    ) => {
      if (String(dir).endsWith(`${path.sep}objects`)) {
        throw new Error("simulated crash before object cleanup");
      }
      return realReaddir(dir, opts as Parameters<typeof fs.readdir>[1]);
    }) as typeof fs.readdir);

    const now = new Date("2026-02-20T10:00:00.000Z");
    await expect(cleanUp(place, now)).rejects.toThrow("simulated crash");
    vi.restoreAllMocks();

    // Expired log files are gone, active version is still readable, orphaned objects still on disk.
    await expect(stat(logFileOf("2026-01-01"))).rejects.toThrow("ENOENT");
    expect(await readVersion(place, "Active.md", active.id)).toMatchObject({ status: "ok" });
    expect(await stat(versionObjectOf(Buffer.from("expired 1")))).toBeTruthy();

    // Two concurrent cleanUp runs finish step 2 without failing each other.
    const [first, second] = await Promise.all([cleanUp(place, now), cleanUp(place, now)]);
    expect(first.status).toBe("ok");
    expect(second.status).toBe("ok");
    const removedTotal =
      (first.status === "ok" ? first.removedObjects : -1) +
      (second.status === "ok" ? second.removedObjects : -1);
    expect(removedTotal).toBe(2);
    await expect(stat(versionObjectOf(Buffer.from("expired 1")))).rejects.toThrow("ENOENT");
    await expect(stat(versionObjectOf(Buffer.from("expired 2")))).rejects.toThrow("ENOENT");
    expect(await readVersion(place, "Active.md", active.id)).toMatchObject({ status: "ok" });
  });
});

test("a change written down twice counts once, so a new note under a name it had left gets no foreign versions", () => {
  const at = "2026-12-20T10:00:00.000Z";
  const there: LogEntry = { at, operationId: "there", moves: [{ from: "A.md", to: "B.md" }] };
  const back: LogEntry = { at, operationId: "back", moves: [{ from: "B.md", to: "A.md" }] };
  const kept: LogEntry = { id: newVersionId(new Date(at)), at, path: "A.md", reason: "save", hash: "0".repeat(64), size: 1 };
  const log = [kept, there, back, there];
  expect([...historyOf(log, "A.md")]).toEqual([kept]);
  expect([...historyOf(log, "B.md")]).toEqual([]);
});
