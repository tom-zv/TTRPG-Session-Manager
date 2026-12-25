import { fork } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import fs, { appendFile, chmod, lstat, mkdir, mkdtemp, readdir, readFile, rm, symlink, truncate, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { NoteChangeDTO, NoteOperationDTO, NoteOperationPreviewDTO, NoteTrashPreviewDTO } from "shared/DTO/notes/types.js";
import notesService from "../notesService.js";
import { commitOperation, getOperations, previewOperation, recoverOperation } from "../operations/runner.js";

const serverFolder = path.resolve(import.meta.dirname, "../../../..");
const childFile = path.join(serverFolder, "tests/fixtures/noteOperationChild.ts");

let base: string;
let vault: string;
let vaultId: string;

const at = (rel: string) => path.join(vault, ...rel.split("/"));
const store = (...rel: string[]) => path.join(base, "location/vaults", vaultId, ...rel);
const sha256 = (bytes: string | Buffer) => createHash("sha256").update(bytes).digest("hex");
const objectOf = (bytes: string | Buffer) => store("objects", sha256(bytes).slice(0, 2), sha256(bytes));

async function put(rel: string, content: string | Buffer): Promise<void> {
  await mkdir(path.dirname(at(rel)), { recursive: true });
  await writeFile(at(rel), content);
}

/** Every entry of the vault, hidden ones too, with the hash of its bytes and its time. */
async function listing(): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  for (const rel of (await readdir(vault, { recursive: true })).sort()) {
    const stats = await lstat(at(rel));
    result[rel] = stats.isFile() ? `${sha256(await readFile(at(rel)))} ${Math.round(stats.mtimeMs)}` : "folder";
  }
  return result;
}

const files: Record<string, string | Buffer> = {
  "Crew/Bom.md": "\uFEFF# Bom\r\n[[Cook]]\r\n",
  "Crew/Captain.md": "# Captain\n[[Crew/Cook]]\n",
  "Crew/Cook.md": Buffer.from([0x23, 0x20, 0xe9, 0x0a, 0xff]),
  "Crew/Deep/Twin.md": "deep\n",
  "Crew/Empty.md": "",
  "Crew/Twin.md": "[[Crew/Deep/Twin]]\n",
  "Crew/board.canvas": "{\"nodes\":[]}",
  "Crew/map.png": Buffer.from([0x89, 0, 255, 1]),
  "Crew/sheet.pdf": Buffer.from([37, 80, 0, 200]),
  "Log.md": "[[Captain]] ![[map.png]]\n",
  "Plain.md": "nothing here\n",
};

beforeEach(async () => {
  // Keep real files and sync calls without waiting for hundreds of disk flushes on a busy host.
  const inMemory = process.platform === "linux" ? await mkdtemp("/dev/shm/vault-trash-").catch(() => null) : null;
  base = await fs.realpath(inMemory ?? await mkdtemp(path.join(os.tmpdir(), "vault-trash-")));
  vault = path.join(base, "vault");
  for (const [index, [rel, content]] of Object.entries(files).entries()) {
    await put(rel, content);
    await utimes(at(rel), 1_600_000_000 + index, 1_600_000_000.25 + index);
  }
  await mkdir(at("Crew/Nothing/Inside"), { recursive: true });
  await mkdir(path.join(base, "location"));
  vi.stubEnv("NOTES_VAULT_DIR", vault);
  vi.stubEnv("NOTES_BACKUP_DIR", path.join(base, "location"));
  vi.spyOn(console, "error").mockImplementation(() => {});
  vaultId = (await notesService.getTree()).vaultId!;
});

afterEach(async () => {
  vi.restoreAllMocks();
  await settled();
  vi.unstubAllEnvs();
  await rm(base, { recursive: true, force: true });
});

/** The last operation once nothing runs any more. */
const settled = (): Promise<NoteOperationDTO | null> => vi.waitFor(async () => {
  const { operation } = await getOperations();
  if (operation?.state === "running") throw new Error("still running");
  return operation;
}, { timeout: 15_000, interval: 20 });

const look = async (change: NoteChangeDTO) => await previewOperation(vaultId, change) as NoteTrashPreviewDTO;
const said = ({ blockers }: Pick<NoteOperationPreviewDTO, "blockers">) => blockers.map(({ message }) => message).join("\n");
const problemsOf = ({ problems }: NoteOperationDTO) => problems.map(({ message }) => message);

async function run(change: NoteChangeDTO): Promise<NoteOperationDTO> {
  const preview = await look(change);
  expect(preview.blockers).toEqual([]);
  expect(await commitOperation(vaultId, preview.id)).toMatchObject({ id: preview.id, state: "running" });
  return (await settled())!;
}
const trash = (...sources: string[]) => run({ kind: "trash", sources });
const restore = async (entryId?: string) => run({ kind: "restore", entryId: entryId ?? (await entries())[0]!.id });
const entries = async () => (await notesService.getTrash()).entries;
const records = async () => (await readdir(store("trash"))).filter(name => name.endsWith(".json")).sort();

/** Does something once, right after the first rename onto a path that matches. */
function afterRename(pattern: RegExp, what: () => Promise<void>): void {
  const real = fs.rename.bind(fs);
  let isDone = false;
  vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
    await real(from, to);
    if (isDone || !pattern.test(String(to))) return;
    isDone = true;
    await what();
  });
}

describe("there and back", () => {
  test("a folder with every kind of file and empty folders comes back with the same bytes and times", async () => {
    const before = await listing();
    const preview = await look({ kind: "trash", sources: ["Crew"] });
    expect(preview).toMatchObject({ entries: [{ path: "Crew", kind: "folder", notes: 6, images: 1, others: 2, folders: 3 }], links: [{ path: "Log.md" }, { path: "Log.md" }] });
    expect(await trash("Crew")).toMatchObject({ kind: "trash", state: "verified", filesDone: 9, filesTotal: 9, problems: [], message: null, entries: [{ path: "Crew" }] });
    expect(Object.keys(await listing())).toEqual(["Log.md", "Plain.md"]);
    expect(await notesService.getTrash()).toMatchObject({ vaultId, unreadable: 0, entries: [{ path: "Crew", kind: "folder", notes: 6, images: 1, others: 2, folders: 3, linkedFrom: 1 }] });
    expect(await restore()).toMatchObject({ kind: "restore", state: "verified", problems: [], entries: [{ path: "Crew" }] });
    expect(await listing()).toEqual(before);
    expect(await entries()).toEqual([]);
  });

  test("several things make one entry each, and one comes back alone, into a folder that is gone meanwhile", async () => {
    await trash("Crew/map.png", "Plain.md", "Crew/Nothing");
    expect((await entries()).map(entry => entry.path).sort()).toEqual(["Crew/Nothing", "Crew/map.png", "Plain.md"]);
    await trash("Crew");
    expect((await entries())[0]).toMatchObject({ path: "Crew" });
    await restore((await entries()).find(entry => entry.path === "Crew/map.png")!.id);
    expect(Object.keys(await listing())).toEqual(["Crew", "Crew/map.png", "Log.md"]);
    // The folder's own entry fits around it, and the image it never had stays.
    expect(await restore((await entries()).find(entry => entry.path === "Crew")!.id)).toMatchObject({ state: "verified" });
    expect(await entries()).toHaveLength(2);
  });

  test("the last note of a vault goes and comes back, although the empty vault cannot be backed up", async () => {
    await rm(at("Crew"), { recursive: true });
    await rm(at("Log.md"));
    const before = await listing();
    const done = await trash("Plain.md");
    expect(await listing()).toEqual({});
    expect(await restore()).toMatchObject({ state: "verified", backupId: done.backupId });
    expect(await listing()).toEqual(before);
  });

  test("Obsidian is not needed and not asked, and a linked folder elsewhere does not matter", async () => {
    await symlink(base, at("Elsewhere"));
    expect(await getOperations()).toMatchObject({ setupProblems: [expect.stringContaining("NOTES_OBSIDIAN_CLI")], trashProblems: [] });
    expect(await trash("Plain.md")).toMatchObject({ state: "verified" });
    vi.stubEnv("NOTES_BACKUP_DIR", "");
    expect((await getOperations()).trashProblems).toEqual([expect.stringContaining("No backup folder")]);
    expect(await look({ kind: "trash", sources: ["Log.md"] })).toMatchObject({ needsSetup: true, blockers: [{ message: expect.stringContaining("No backup folder") }] });
  });

  test("an entry that came back can go again, and then it is another entry", async () => {
    await trash("Plain.md");
    const [first] = await entries();
    await restore();
    await trash("Plain.md");
    expect(await entries()).toHaveLength(1);
    expect((await entries())[0]!.id).not.toBe(first!.id);
    await expect(look({ kind: "restore", entryId: first!.id })).rejects.toMatchObject({ statusCode: 404 });
  });
});

describe("what stops it before anything goes", () => {
  test("hidden and linked entries in the folder", async () => {
    await put("Crew/Deep/.secret", "x");
    await symlink(at("Plain.md"), at("Crew/Link.md"));
    expect(said(await look({ kind: "trash", sources: ["Crew"] }))).toMatch(/\.secret[^]*Link\.md|Link\.md[^]*\.secret/);
  });

  test("an edit after the look, during the backup, or right after it", async () => {
    const seen = await look({ kind: "trash", sources: ["Plain.md"] });
    await put("Plain.md", "newer\n");
    await expect(commitOperation(vaultId, seen.id)).rejects.toMatchObject({ statusCode: 409, body: { code: "look-again" } });
    for (const moment of [/objects/, /Z-[0-9a-f]{64}\.json$/]) {
      const { id } = await look({ kind: "trash", sources: ["Plain.md"] });
      afterRename(moment, () => put("Plain.md", `edited at ${moment}\n`));
      await expect(commitOperation(vaultId, id)).rejects.toMatchObject({ statusCode: 409, body: { code: "look-again" } });
      vi.mocked(fs.rename).mockRestore();
      expect(await readFile(at("Plain.md"), "utf8")).toBe(`edited at ${moment}\n`);
    }
    expect((await notesService.getTrash()).entries).toEqual([]);
  });

  test("another change since the look, as from a second window: look again, also with the clock set back", async () => {
    const older = await look({ kind: "trash", sources: ["Crew"] });
    await trash("Plain.md");
    const between = await listing();
    await expect(commitOperation(vaultId, older.id)).rejects.toMatchObject({ statusCode: 409 });
    expect(await listing()).toEqual(between);
    expect((await getOperations()).operation).toMatchObject({ kind: "trash", state: "verified" });

    vi.spyOn(Date, "now").mockReturnValue(Date.UTC(2020, 0, 31, 23, 59));
    expect(await trash("Crew")).toMatchObject({ state: "verified", entries: [{ path: "Crew" }] });
    expect((await entries()).map(entry => entry.path).sort()).toEqual(["Crew", "Plain.md"]);
  });

  test("a file too large to be read back at once", async () => {
    const change: NoteChangeDTO = { kind: "trash", sources: ["Crew"] };
    const film = at("Crew/film.pdf");
    await put("Crew/film.pdf", "");
    const small = await look(change);
    expect(small.blockers).toEqual([]);

    await truncate(film, 2 ** 31);
    await chmod(film, 0o000); // The size alone must suffice to refuse it.
    const large = await look(change);
    expect(said(large)).toContain("Crew/film.pdf is larger than 2 GB");
    await expect(commitOperation(vaultId, large.id)).rejects.toMatchObject({ statusCode: 409, body: { code: "blocked" } });
    await expect(commitOperation(vaultId, small.id)).rejects.toMatchObject({ statusCode: 409, body: { code: "look-again" } });

    await chmod(film, 0o600);
    await truncate(film, 0);
    await expect(commitOperation(vaultId, large.id)).rejects.toMatchObject({ statusCode: 409, body: { code: "look-again" } });
  });

  test("a new file of the name, or a damaged copy, keeps the entry whole", async () => {
    await trash("Crew/Captain.md");
    await put("New/Captain.md", "another\n");
    const [entry] = await entries();
    expect(said(await look({ kind: "restore", entryId: entry!.id }))).toContain("Rename the file they lead to now");
    await rm(at("New"), { recursive: true });
    await writeFile(objectOf(files["Crew/Captain.md"]!), "rotten");
    const damaged = await look({ kind: "restore", entryId: entry!.id });
    expect(said(damaged)).toContain("stored copy of Crew/Captain.md is missing or damaged");
    await expect(commitOperation(vaultId, damaged.id)).rejects.toMatchObject({ statusCode: 409, body: { code: "blocked" } });
    expect(await entries()).toEqual([entry]);
  });
});

describe("something changes while it runs", () => {
  /** Edits a file once the operation's record is on disk, when the backup is long done. */
  const editAfterJournal = (rel: string, text: string) => afterRename(/operations\/[^/]+$/, () => put(rel, text));

  test("the first file: nothing goes, and no entry is left", async () => {
    editAfterJournal("Crew/Bom.md", "my edit\n");
    const before = await listing();
    const done = await trash("Crew");
    expect(done).toMatchObject({ state: "failed", message: expect.stringContaining("Nothing was removed") });
    expect(problemsOf(done)).toEqual([expect.stringContaining("Crew/Bom.md was changed since")]);
    expect(await listing()).toEqual({ ...before, "Crew/Bom.md": expect.stringContaining(sha256("my edit\n")) });
    expect(await records()).toEqual([]);
  });

  test("a later file: it stays, and Put back brings the others back", async () => {
    const before = await listing();
    editAfterJournal("Crew/Cook.md", "my edit\n");
    const stopped = await trash("Crew");
    expect(stopped.state).toBe("needs-recovery");
    expect(await lstat(at("Crew/Captain.md")).catch(() => null)).toBeNull();
    expect(said(await look({ kind: "trash", sources: ["Log.md"] }))).toContain("waits for you");
    expect(await entries()).toHaveLength(1);
    const back = await recoverOperation(vaultId, stopped.id, "restore");
    expect(back).toMatchObject({ state: "restored", problems: [{ message: expect.stringContaining("Crew/Cook.md was changed since") }] });
    expect(await listing()).toEqual({ ...before, "Crew/Cook.md": expect.stringContaining(sha256("my edit\n")) });
    expect(await records()).toEqual([]);
  });

  test("Keep as it is leaves the whole entry in the trash, also without the backup's list", async () => {
    const before = await listing();
    editAfterJournal("Crew/Cook.md", "my edit\n");
    const stopped = await trash("Crew");
    await rm(store("backups"), { recursive: true });
    expect(await recoverOperation(vaultId, stopped.id, "keep")).toMatchObject({ state: "accepted" });
    const [entry] = await entries();
    expect(entry).toMatchObject({ notes: 6, images: 1, others: 2 });
    expect(said(await look({ kind: "restore", entryId: entry!.id }))).toContain("Something else is at Crew/Cook.md");
    await rm(at("Crew/Cook.md"));
    expect(await restore(entry!.id)).toMatchObject({ state: "verified" });
    expect(await listing()).toEqual(before);
  });

  test("a new file in the folder keeps the folder; once it is out of the way Check again is content", async () => {
    editAfterJournal("Crew/New.md", "new\n");
    const stopped = await trash("Crew");
    expect(problemsOf(stopped)).toEqual(["Crew is still in the vault"]);
    expect(await recoverOperation(vaultId, stopped.id, "check")).toMatchObject({ state: "needs-recovery" });
    await fs.rename(at("Crew/New.md"), at("New.md"));
    expect(await recoverOperation(vaultId, stopped.id, "check")).toMatchObject({ state: "verified", problems: [] });
    expect(await entries()).toHaveLength(1);
  });

  test("somebody's new file at the place of one that went is never replaced, and the entry stays", async () => {
    editAfterJournal("Crew/Cook.md", "my edit\n");
    const stopped = await trash("Crew");
    await put("Crew/Captain.md", "a new captain\n");
    const partly = await recoverOperation(vaultId, stopped.id, "restore");
    expect(partly).toMatchObject({ state: "needs-recovery", problems: [{ message: "There is another file at Crew/Captain.md" }] });
    expect(await readFile(at("Crew/Captain.md"), "utf8")).toBe("a new captain\n");
    expect(await entries()).toHaveLength(1);
    await rm(at("Crew/Captain.md"));
    expect(await recoverOperation(vaultId, stopped.id, "restore")).toMatchObject({ state: "restored" });
    expect(await readFile(at("Crew/Captain.md"), "utf8")).toBe(files["Crew/Captain.md"]);
  });

  test("a restore meets a new file: nothing is replaced, and Put back takes out only what it wrote", async () => {
    await trash("Crew");
    const without = await listing();
    editAfterJournal("Crew/Twin.md", "mine\n");
    const stopped = await restore();
    expect(stopped.state).toBe("needs-recovery");
    expect(problemsOf(stopped)).toContain("Crew/Twin.md is another file");
    await put("Crew/Captain.md", "edited after\n");
    expect(await recoverOperation(vaultId, stopped.id, "restore")).toMatchObject({ state: "restored" });
    expect(await listing()).toEqual({
      ...without, Crew: "folder",
      "Crew/Twin.md": expect.stringContaining(sha256("mine\n")), "Crew/Captain.md": expect.stringContaining(sha256("edited after\n")),
    });
    expect(await entries()).toHaveLength(1);
  });

  test("a file put in place of the one being written back is kept, and the restore does not count as done", async () => {
    await trash("Plain.md");
    const without = await listing();
    const realLink = fs.link.bind(fs);
    let hidden = "";
    vi.spyOn(fs, "link").mockImplementation(async (from, to) => {
      await realLink(from, to);
      if (to !== at("Plain.md")) return;
      hidden = path.basename(String(from));
      await writeFile(path.join(base, "saved"), "theirs\n");
      await fs.rename(path.join(base, "saved"), from);
    });
    const failed = await restore();
    expect(failed).toMatchObject({ state: "failed", message: expect.stringContaining("Plain.md") });
    expect(await listing()).toEqual({ ...without, [hidden]: expect.stringContaining(sha256("theirs\n")) });
    expect(await entries()).toHaveLength(1);
  });

  test("a mark left on an entry by a crash goes once its files are missing, whatever the answer", async () => {
    await trash("Crew");
    editAfterJournal("Crew/Twin.md", "mine\n");
    const stopped = await restore();
    const [name] = await records();
    const record = JSON.parse(await readFile(store("trash", name!), "utf8")) as object;
    await writeFile(store("trash", name!), JSON.stringify({ ...record, restoredAt: new Date().toISOString() }));
    expect(await entries()).toEqual([]);
    await recoverOperation(vaultId, stopped.id, "keep");
    expect(await entries()).toHaveLength(1);
  });

  test("Put back of a restore leaves a file whose stored copy was damaged since: it is the last good one", async () => {
    await trash("Crew");
    editAfterJournal("Crew/Twin.md", "mine\n");
    const stopped = await restore();
    await writeFile(objectOf(files["Crew/Captain.md"]!), "rotten");
    const partly = await recoverOperation(vaultId, stopped.id, "restore");
    expect(partly).toMatchObject({ state: "needs-recovery", message: expect.stringContaining("Crew/Captain.md") });
    expect(await readFile(at("Crew/Captain.md"), "utf8")).toBe(files["Crew/Captain.md"]);
    expect(Object.keys(await listing()).filter(rel => rel.endsWith(".md"))).toEqual(["Crew/Captain.md", "Crew/Twin.md", "Log.md", "Plain.md"]);
  });

  test("a file that cannot be removed stops it with the rest untouched", async () => {
    await chmod(at("Crew/Deep"), 0o555);
    const stopped = await trash("Crew");
    await chmod(at("Crew/Deep"), 0o755);
    expect(stopped).toMatchObject({ state: "needs-recovery" });
    const before = await listing();
    expect(await recoverOperation(vaultId, stopped.id, "restore")).toMatchObject({ state: "restored" });
    expect(await listing()).toMatchObject(before);
  });
});

describe("damaged and old records", () => {
  test("a cut off entry is counted and hides no other; a cut off journal stops the next change and shows the entry", async () => {
    await trash("Plain.md", "Log.md");
    const [name] = await records();
    await truncate(store("trash", name!), 50);
    expect(await notesService.getTrash()).toMatchObject({ unreadable: 1, entries: [expect.anything()] });
    const [journal] = await readdir(store("operations"));
    await truncate(store("operations", journal!), 50);
    expect((await getOperations()).trashProblems).toEqual([expect.stringContaining(`operations/${journal}`)]);
    expect((await notesService.getTrash()).entries).toHaveLength(1);
    await expect(look({ kind: "trash", sources: ["Crew"] })).rejects.toMatchObject({ statusCode: 500 });
    await rm(store("operations", journal!));
  });

  test("an entry that names a place outside itself is not trusted", async () => {
    await trash("Plain.md");
    const [name] = await records();
    const record = JSON.parse(await readFile(store("trash", name!), "utf8"));
    record.files[0].path = "Log.md";
    await writeFile(store("trash", name!), JSON.stringify(record));
    expect(await notesService.getTrash()).toMatchObject({ entries: [], unreadable: 1 });
  });

  test("a journal from before there was a trash is a move, and the next change can start", async () => {
    const old = {
      version: 1, id: `20260101T000000000Z-${"a".repeat(32)}`, vaultId, source: "A.md", destination: "B.md", state: "verified",
      owner: { pid: 1, started: "" }, startedAt: "2026-01-01T00:00:00.000Z", finishedAt: "2026-01-01T00:00:01.000Z",
      backupId: `20260101T000000000Z-${"b".repeat(64)}`, moves: [{ from: "A.md", to: "B.md", step: "confirmed" }],
      createFolders: [], removeFolders: [], mayChange: [], before: [], seen: [], linksChecked: 3, message: null, problems: [],
    };
    await mkdir(store("operations"), { recursive: true });
    await writeFile(store("operations", `${old.id}.json`), JSON.stringify(old));
    expect((await getOperations()).operation).toMatchObject({ kind: "move", source: "A.md", destination: "B.md", state: "verified", filesDone: 1 });
    expect(await trash("Plain.md")).toMatchObject({ state: "verified" });
  });
});

describe("images", () => {
  test("each with every place that may use it, and complete only when all was read", async () => {
    await put("Maps/used.png", "1");
    await put("Maps/alone.png", "22");
    await put("Uses.md", "---\ncover: \"[[used.png]]\"\n---\n%% ![[used.png]] %%\n<img src=\"Maps/used.png\">\n");
    await put("Board.canvas", JSON.stringify({ nodes: [{ type: "file", file: "Maps/used.png" }] }));
    const { images, complete, incompleteReason } = await notesService.getImages();
    expect(images.map(({ path: rel, uses }) => [rel, uses.map(use => `${use.path}:${use.line}`)])).toEqual([
      ["Crew/map.png", ["Log.md:1"]], ["Maps/alone.png", []], ["Maps/used.png", ["Uses.md:2", "Uses.md:4", "Uses.md:5", "Board.canvas:0"]],
    ]);
    expect(images[1]).toMatchObject({ size: 2, modifiedAt: expect.stringContaining("T") });
    // Cook.md is not UTF-8.
    expect([complete, incompleteReason]).toEqual([false, expect.stringContaining("Crew/Cook.md")]);
    await rm(at("Crew/Cook.md"));
    expect(await notesService.getImages()).toMatchObject({ complete: true, incompleteReason: null });
    await writeFile(path.join(base, "Linked.canvas"), "{}");
    await symlink(path.join(base, "Linked.canvas"), at("Linked.canvas"));
    expect(await notesService.getImages()).toMatchObject({ complete: false, incompleteReason: expect.stringContaining("Linked.canvas") });
    await rm(at("Linked.canvas"));
    await chmod(at("Log.md"), 0o000);
    expect(await notesService.getImages()).toMatchObject({ complete: false, incompleteReason: expect.stringContaining("Log.md") });
  });
});

describe("a server killed in the middle", { timeout: 60_000 }, () => {
  async function killedAt(pauseAt: string, env: Record<string, string>): Promise<void> {
    const child = fork(childFile, { cwd: serverFolder, execArgv: ["--import", "tsx"], env: { ...process.env, PAUSE_AT: pauseAt, ...env } });
    const [message] = await Promise.race([once(child, "message"), once(child, "exit")]);
    expect(message).toBe("paused");
    child.kill("SIGKILL");
    expect(await once(child, "exit")).toEqual([null, "SIGKILL"]);
  }
  const trashing = { TRASH: "Crew" };

  test.each(["trash record", "first file"])("before the first file (%s): nothing happened and no entry is left", async moment => {
    const before = await listing();
    await killedAt(moment, trashing);
    expect(await entries()).toEqual([]);
    expect(await settled()).toMatchObject({ state: "failed", problems: [] });
    expect(await listing()).toEqual(before);
    expect(await records()).toEqual([]);
  });

  test("between two files, and again during Put back: everything comes back", async () => {
    const before = await listing();
    await killedAt("second file", trashing);
    const stopped = (await settled())!;
    expect(stopped).toMatchObject({ state: "needs-recovery" });
    expect(await entries()).toHaveLength(1);
    await killedAt("", { RESTORE: stopped.id });
    expect((await getOperations()).operation).toMatchObject({ state: "needs-recovery" });
    expect(await recoverOperation(vaultId, stopped.id, "restore")).toMatchObject({ state: "restored", problems: [] });
    expect(await listing()).toEqual(before);
  });

  test("with an edit and a new file while no server ran: both survive Put back", async () => {
    const before = await listing();
    await killedAt("second file", trashing);
    await appendFile(at("Crew/Twin.md"), "my edit\n");
    await put("Crew/Bom.md", "new at the old place\n");
    const mine = Object.fromEntries(Object.entries(await listing()).filter(([rel]) => /Twin\.md$|Bom/.test(rel)));
    const stopped = (await settled())!;
    // The disk alone cannot tell the new file from an edit of the old one, so the entry is not given up.
    expect(stopped).toMatchObject({ state: "needs-recovery" });
    expect(await recoverOperation(vaultId, stopped.id, "restore"))
      .toMatchObject({ state: "needs-recovery", problems: [{ message: "There is another file at Crew/Bom.md" }] });
    expect(await listing()).toEqual({ ...before, ...mine });
    expect(await recoverOperation(vaultId, stopped.id, "keep")).toMatchObject({ state: "accepted" });
    expect(await entries()).toHaveLength(1);
  });

  test.each(["folders", "check"])("after the last file (%s): the disk says that it worked", async moment => {
    await killedAt(moment, trashing);
    expect(await settled()).toMatchObject({ state: "verified", problems: [] });
    expect(Object.keys(await listing())).toEqual(["Log.md", "Plain.md"]);
    expect(await entries()).toHaveLength(1);
  });

  test("before the folders of an empty one go: it stays", async () => {
    const before = await listing();
    await killedAt("folders", { TRASH: "Crew/Nothing" });
    expect(await settled()).toMatchObject({ state: "failed" });
    expect(await listing()).toEqual(before);
  });

  test("during a restore, before a file and after the first: nothing is there, or all of it goes out again", async () => {
    const before = await listing();
    await trash("Crew");
    const without = await listing();
    const [entry] = await entries();
    await killedAt("first write", { ENTRY: entry!.id });
    expect(await settled()).toMatchObject({ kind: "restore", state: "failed" });
    expect(await listing()).toEqual(without);

    await killedAt("second file", { ENTRY: entry!.id });
    const stopped = (await settled())!;
    expect(stopped).toMatchObject({ state: "needs-recovery" });
    // No half written hidden file is left, which would keep the folder from going again.
    expect(Object.keys(await listing()).filter(rel => rel.endsWith(".tmp"))).toEqual([]);
    await killedAt("second file", { RESTORE: stopped.id });
    await appendFile(at("Crew/Captain.md"), "my edit\n");
    expect(await recoverOperation(vaultId, stopped.id, "restore")).toMatchObject({ state: "restored" });
    expect(Object.keys(await listing())).toEqual(["Crew", "Crew/Captain.md", "Log.md", "Plain.md"]);
    expect(await entries()).toEqual([entry]);
    await rm(at("Crew"), { recursive: true });
    expect(await restore()).toMatchObject({ state: "verified" });
    expect(await listing()).toEqual(before);
  });
});
