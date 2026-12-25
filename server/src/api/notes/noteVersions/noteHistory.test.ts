import { fork } from "node:child_process";
import { once } from "node:events";
import fs, { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { NoteOperationDTO, NoteOperationRecovery, NoteSaveReason } from "shared/DTO/notes/types.js";
import { installFakeObsidian, type FakeObsidian } from "../../../../tests/support/fakeObsidian.js";
import currentService from "../notesService.js";
import { operationTiming } from "../operations/runner.js";
import type { LogEntry } from "./format.js";

const serverFolder = path.resolve(import.meta.dirname, "../../../..");
const timing = { ...operationTiming };

let base: string;
let vault: string;
let vaultId: string;
let obsidian: FakeObsidian;
/** Another one after `restart`. */
let notesService: typeof currentService;

const at = (rel: string) => path.join(vault, ...rel.split("/"));
const read = (rel: string) => readFile(at(rel), "utf8");
const store = () => path.join(base, "location/vaults", vaultId);
const logFolder = () => path.join(store(), "versions/log");

beforeEach(async () => {
  base = await fs.realpath(await mkdtemp(path.join(os.tmpdir(), "note-history-")));
  vault = path.join(base, "vault");
  await mkdir(at("Crew"), { recursive: true });
  await mkdir(path.join(base, "location"));
  await writeFile(at("Crew/Captain.md"), "captain 1");
  await writeFile(at("Crew/Cook.md"), "cook 1");
  await writeFile(at("Log.md"), "[[Captain]]\n");
  obsidian = await installFakeObsidian(path.join(base, "obsidian"), vault);
  vi.stubEnv("NOTES_VAULT_DIR", vault);
  vi.stubEnv("NOTES_BACKUP_DIR", path.join(base, "location"));
  for (const [name, value] of Object.entries(obsidian.env)) vi.stubEnv(name, value);
  vi.spyOn(console, "error").mockImplementation(() => {});
  Object.assign(operationTiming, { verifyMs: 350, pauseMs: 20, quietMs: 20 });
  notesService = currentService;
  vaultId = (await notesService.getTree()).vaultId!;
});

afterEach(async () => {
  // A day's backup may still be writing.
  await backupsDone();
  Object.assign(operationTiming, timing);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await rm(base, { recursive: true, force: true });
});

const backupsDone = () => vi.waitFor(async () => {
  if ((await notesService.listBackups()).running) throw new Error("still backing up");
}, { timeout: 10_000 });

/** A server that remembers nothing. */
async function restart(): Promise<void> {
  vi.resetModules();
  notesService = (await import("../notesService.js")).default;
}

async function save(rel: string, content: string, reason?: NoteSaveReason) {
  const { hash } = await notesService.getNote(rel);
  return notesService.saveNote(rel, content, hash, reason);
}

/** The texts a note had, newest first. */
async function textsOf(rel: string): Promise<string[]> {
  const { versions, problem } = await notesService.getVersions(rel);
  expect(problem).toBeNull();
  return Promise.all(versions.map(async ({ id }) => (await notesService.getVersion(rel, id)).content));
}

const settled = () => vi.waitFor(async () => {
  const { operation } = await notesService.getOperations();
  if (operation?.state === "running") throw new Error("still running");
  return operation!;
}, { timeout: 15_000, interval: 20 });

async function move(source: string, destination: string): Promise<NoteOperationDTO> {
  const { id, blockers } = await notesService.previewOperation(vaultId, { kind: "move", source, destination });
  expect(blockers).toEqual([]);
  await notesService.commitOperation(vaultId, id);
  return settled();
}

const decide = async (action: NoteOperationRecovery) =>
  notesService.recoverOperation(vaultId, (await settled()).id, action);

async function logLines(): Promise<LogEntry[]> {
  const names = (await readdir(logFolder()).catch(() => [])).sort();
  const texts = await Promise.all(names.map(name => readFile(path.join(logFolder(), name), "utf8")));
  return texts.join("").split("\n").filter(Boolean).map(line => JSON.parse(line) as LogEntry);
}

/** Lets nothing be opened for writing below `folder`, as on a full disk. */
function fillDisk(folder: string): () => void {
  const realOpen = fs.open.bind(fs);
  const spy = vi.spyOn(fs, "open").mockImplementation(async (target, flags, mode) => {
    if (String(target).startsWith(folder) && flags !== undefined && flags !== "r" && (typeof flags === "string" || (flags & (fs.constants.O_WRONLY | fs.constants.O_RDWR)) !== 0)) {
      throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
    }
    return realOpen(target, flags, mode);
  });
  return () => spy.mockRestore();
}

describe("what a save keeps", () => {
  test("the text it replaces, exactly, and says what replaced it", async () => {
    await writeFile(at("Crew/Cook.md"), "\uFEFFa\r\nb\nc\r");
    expect(await save("Crew/Cook.md", "two")).toMatchObject({ content: "two", historyProblem: null });
    await save("Crew/Cook.md", "three", "cue");
    await save("Crew/Cook.md", "\uFEFFa\r\nb\nc\r", "restore");
    expect((await notesService.getVersions("Crew/Cook.md")).versions.map(({ reason, size }) => [reason, size]))
      .toEqual([["restore", 5], ["cue", 3], ["save", 10]]);
    expect(await textsOf("Crew/Cook.md")).toEqual(["three", "two", "\uFEFFa\r\nb\nc\r"]);
  });

  test("nothing when it is refused, or when it changes nothing", async () => {
    await expect(notesService.saveNote("Log.md", "mine", "0".repeat(64))).rejects.toMatchObject({ statusCode: 412 });
    await save("Log.md", "[[Captain]]\n");
    expect(await textsOf("Log.md")).toEqual([]);
  });

  test("of two saves sent at once from the same text one wins, and its history has that text once", async () => {
    const { hash } = await notesService.getNote("Log.md");
    const results = await Promise.allSettled([notesService.saveNote("Log.md", "one", hash), notesService.saveNote("Log.md", "two", hash)]);
    expect(results.map(({ status }) => status)).toEqual(["fulfilled", "rejected"]);
    expect(await read("Log.md")).toBe("one");
    expect(await textsOf("Log.md")).toEqual(["[[Captain]]\n"]);
  });

  test("a full disk, a missing folder and no folder at all do not fail the save, and it says so", async () => {
    // The day's backup would run into the same full disk.
    await save("Crew/Cook.md", "cook 2");
    await backupsDone();
    const empty = fillDisk(path.join(base, "location"));
    const { historyProblem } = await save("Log.md", "two");
    expect(historyProblem).toContain("disk is full");
    empty();
    expect(await textsOf("Log.md")).toEqual([]);

    vi.stubEnv("NOTES_BACKUP_DIR", path.join(base, "unplugged"));
    expect((await save("Log.md", "three")).historyProblem).toContain("cannot be found");
    expect(await notesService.getVersions("Log.md")).toEqual({ versions: [], problem: expect.stringContaining("cannot be found") });
    vi.stubEnv("NOTES_BACKUP_DIR", "");
    expect((await save("Log.md", "four")).historyProblem).toContain("No backup folder");
    expect(await read("Log.md")).toBe("four");
    expect(historyProblem).not.toContain(base);
  });

  test("a server killed between the version and the note has kept the text, and the note is whole", async () => {
    const child = fork(path.join(serverFolder, "tests/fixtures/noteSaveChild.ts"), {
      cwd: serverFolder, execArgv: ["--import", "tsx"], env: { ...process.env, NOTE: "Log.md", TEXT: "new" },
    });
    const [message] = await once(child, "message") as [unknown];
    expect(message).toBe("paused");
    child.kill("SIGKILL");
    await once(child, "exit");
    expect(await read("Log.md")).toBe("[[Captain]]\n");
    expect(await textsOf("Log.md")).toEqual(["[[Captain]]\n"]);
  }, 30_000);

  test("autosaves are thinned out only while the app wrote the text itself, and foreign text is marked", async () => {
    await save("Log.md", "auto 1", "autosave");
    await save("Log.md", "auto 2", "autosave");
    await save("Log.md", "auto 3", "autosave");
    expect(await textsOf("Log.md")).toEqual(["[[Captain]]\n"]);
    await writeFile(at("Log.md"), "from Obsidian");
    await save("Log.md", "auto 4", "autosave");
    expect(await textsOf("Log.md")).toEqual(["from Obsidian", "[[Captain]]\n"]);
    expect((await notesService.getVersions("Log.md")).versions.map(({ outside }) => outside)).toEqual([true, false]);
    // What was written before a restart is not known to be the app's, so it is kept, but not called foreign.
    await restart();
    await save("Log.md", "auto 5", "autosave");
    expect((await textsOf("Log.md"))[0]).toBe("auto 4");
    expect((await notesService.getVersions("Log.md")).versions[0]!.outside).toBe(false);
  });

  test("an autosave that changes nothing does not make a text from outside the app's own", async () => {
    await save("Log.md", "auto 1", "autosave");
    await writeFile(at("Log.md"), "from Obsidian");
    await save("Log.md", "from Obsidian", "autosave");
    await save("Log.md", "auto 2", "autosave");
    expect((await textsOf("Log.md"))[0]).toBe("from Obsidian");
  });

  test("a save by hand of a text that was autosaved keeps that text from being thinned out", async () => {
    await save("Log.md", "one", "autosave");
    await save("Log.md", "one");
    await save("Log.md", "two", "autosave");
    expect(await textsOf("Log.md")).toEqual(["one", "[[Captain]]\n"]);
  });

  test("what the app wrote to a name before another note got it says nothing about that note", async () => {
    await save("Crew/Cook.md", "cook 2");
    await move("Crew/Cook.md", "Crew/Chef.md");
    await move("Crew/Captain.md", "Crew/Cook.md");
    await save("Crew/Cook.md", "captain 2");
    expect((await notesService.getVersions("Crew/Cook.md")).versions[0]!.outside).toBe(false);
  });
});

describe("a moved note", () => {
  test("takes its versions along, once, also over a restart, and a new note under its old name starts empty", async () => {
    await save("Crew/Captain.md", "captain 2");
    await move("Crew/Captain.md", "Crew/Skipper.md");
    expect(await textsOf("Crew/Skipper.md")).toEqual(["captain 1"]);
    await restart();
    await notesService.createNote("Crew/Captain.md", vaultId);
    await save("Crew/Captain.md", "another");
    await save("Crew/Skipper.md", "captain 3");
    expect(await textsOf("Crew/Skipper.md")).toEqual(["captain 2", "captain 1"]);
    expect(await textsOf("Crew/Captain.md")).toEqual([""]);
    expect((await logLines()).filter(line => "moves" in line)).toHaveLength(1);
  });

  test("lists what was kept while the log could not be read just after the move", async () => {
    await save("Crew/Captain.md", "captain 2");
    // One earlier day of the log lies on a bad sector.
    const damaged = path.join(logFolder(), `${new Date(Date.now() - 86_400_000).toISOString().slice(0, 10)}.jsonl`);
    await writeFile(damaged, "");
    const realOpen = fs.open.bind(fs);
    const spy = vi.spyOn(fs, "open").mockImplementation(async (target, flags, mode) => {
      if (String(target) === damaged) throw Object.assign(new Error("EIO: i/o error"), { code: "EIO" });
      return realOpen(target, flags, mode);
    });
    await move("Crew/Captain.md", "Crew/Skipper.md");
    await save("Crew/Skipper.md", "captain 3");
    spy.mockRestore();
    await restart();
    expect(await textsOf("Crew/Skipper.md")).toEqual(["captain 2", "captain 1"]);
  });

  test("two notes that swap names through a third keep their own versions", async () => {
    await save("Crew/Captain.md", "captain 2");
    await save("Crew/Cook.md", "cook 2");
    await move("Crew/Captain.md", "Crew/Temp.md");
    await move("Crew/Cook.md", "Crew/Captain.md");
    await move("Crew/Temp.md", "Crew/Cook.md");
    expect(await textsOf("Crew/Cook.md")).toEqual(["captain 1"]);
    expect(await textsOf("Crew/Captain.md")).toEqual(["cook 1"]);
  });

  test("keeps them in order when the move could not be recorded until later", async () => {
    await save("Crew/Captain.md", "captain 2");
    // Only the line of the move is refused. The saves behind it work.
    const realOpen = fs.open.bind(fs);
    let isRefusing = true;
    vi.spyOn(fs, "open").mockImplementation(async (target, flags, mode) => {
      const handle = await realOpen(target, flags, mode);
      if (!isRefusing || path.dirname(String(target)) !== logFolder()) return handle;
      const write = handle.write.bind(handle) as (...args: unknown[]) => Promise<never>;
      handle.write = ((buffer: Buffer, ...rest: unknown[]) => buffer.includes('"moves"')
        ? Promise.reject(Object.assign(new Error("ENOSPC"), { code: "ENOSPC" }))
        : write(buffer, ...rest)) as unknown as typeof handle.write;
      return handle;
    });
    await move("Crew/Captain.md", "Crew/Skipper.md");
    await save("Crew/Skipper.md", "captain 3");
    expect(await textsOf("Crew/Skipper.md")).toEqual(["captain 2", "captain 1"]);
    await move("Crew/Skipper.md", "Crew/Boss.md");
    await save("Crew/Boss.md", "captain 4");
    expect((await logLines()).filter(line => "moves" in line)).toEqual([]);
    isRefusing = false;
    await restart();
    await save("Crew/Boss.md", "captain 5");
    expect((await logLines()).filter(line => "moves" in line)).toHaveLength(2);
    expect(await textsOf("Crew/Boss.md")).toEqual(["captain 4", "captain 3", "captain 2", "captain 1"]);
  });

  describe("while its move waits for a decision", () => {
    const mendLink = () => writeFile(at("Log.md"), "[[Skipper]]\n");

    /** "captain 2" is moved, a link stays broken, and the note is saved twice under its new name. */
    async function saveDuringTrouble() {
      await save("Crew/Captain.md", "captain 2");
      await obsidian.behave({ trouble: { move: 1, what: "stop-half-way" } });
      expect(await move("Crew/Captain.md", "Crew/Skipper.md")).toMatchObject({ state: "needs-recovery" });
      await save("Crew/Skipper.md", "captain 3");
      await save("Log.md", "[[Captain]]\nmore\n");
      await save("Crew/Skipper.md", "captain 4");
      expect(await textsOf("Crew/Skipper.md")).toEqual(["captain 3", "captain 2"]);
    }

    test.each([
      ["Keep as it is", "keep", "accepted", false],
      ["Keep as it is after a restart", "keep", "accepted", true],
      ["Check again", "check", "verified", false],
      ["Check again after a restart", "check", "verified", true],
    ] as const)("keeps every version after %s, with those from before and after", async (_name, action, state, isRestarted) => {
      await saveDuringTrouble();
      if (action === "check") await mendLink();
      if (isRestarted) await restart();
      expect(await decide(action)).toMatchObject({ state });
      expect(await textsOf("Crew/Skipper.md")).toEqual(["captain 3", "captain 2", "captain 1"]);
      if (isRestarted) await restart();
      await save("Crew/Skipper.md", "captain 5");
      expect(await textsOf("Crew/Skipper.md")).toEqual(["captain 4", "captain 3", "captain 2", "captain 1"]);
      expect(await textsOf("Crew/Captain.md")).toEqual([]);
      expect((await textsOf("Log.md")).at(-1)).toBe("[[Captain]]\n");
    });

    test.each([false, true])("takes the versions from its new name back with Put back (restarted: %s)", async isRestarted => {
      await saveDuringTrouble();
      // Only a note with the bytes it was moved with is put back.
      await save("Crew/Skipper.md", "captain 2");
      await save("Log.md", "[[Captain]]\n");
      if (isRestarted) await restart();
      expect(await decide("restore")).toMatchObject({ state: "restored" });
      if (isRestarted) await restart();
      await save("Crew/Captain.md", "captain 5");
      const texts = ["captain 2", "captain 4", "captain 3", "captain 2", "captain 1"];
      expect(await textsOf("Crew/Captain.md")).toEqual(texts);
      await writeFile(at("Crew/Skipper.md"), "somebody else");
      await save("Crew/Skipper.md", "somebody else 2");
      expect(await textsOf("Crew/Skipper.md")).toEqual(["somebody else"]);
      expect(await textsOf("Crew/Captain.md")).toEqual(texts);
    });

    test("shares none with a new note that got its old name meanwhile", async () => {
      await saveDuringTrouble();
      await notesService.createNote("Crew/Captain.md", vaultId);
      await save("Crew/Captain.md", "new 1");
      await save("Crew/Captain.md", "new 2");
      expect(await decide("keep")).toMatchObject({ state: "accepted" });
      expect(await textsOf("Crew/Captain.md")).toEqual(["new 1", ""]);
      expect(await textsOf("Crew/Skipper.md")).toEqual(["captain 3", "captain 2", "captain 1"]);
    });

    test("keeps what was saved under its old name, when the rest of its folder is moved by hand", async () => {
      await save("Crew/Captain.md", "captain 2");
      await save("Crew/Cook.md", "cook 2");
      await obsidian.behave({ trouble: { move: 2, what: "refuse" } });
      expect(await move("Crew", "Team")).toMatchObject({ state: "needs-recovery" });
      const went = (await readdir(at("Team")))[0]!;
      const stayed = (await readdir(at("Crew")))[0]!;
      const [first, second] = [went, stayed].map(name => (name === "Cook.md" ? "cook" : "captain"));
      await save(`Team/${went}`, `${first} 3`);
      await save(`Crew/${stayed}`, `${second} 3`);
      await fs.rename(at(`Crew/${stayed}`), at(`Team/${stayed}`));
      await save(`Team/${stayed}`, `${second} 4`);
      expect(await decide("keep")).toMatchObject({ state: "accepted" });
      expect(await textsOf(`Team/${went}`)).toEqual([`${first} 2`, `${first} 1`]);
      expect(await textsOf(`Team/${stayed}`)).toEqual([`${second} 3`, `${second} 2`, `${second} 1`]);
      expect(await textsOf(`Crew/${stayed}`)).toEqual([]);
    });
  });

  test("that was put back after a failed move keeps its versions under its own name", async () => {
    await save("Crew/Captain.md", "captain 2");
    await obsidian.behave({ trouble: { move: 1, what: "stop-half-way" } });
    expect(await move("Crew/Captain.md", "Crew/Skipper.md")).toMatchObject({ state: "needs-recovery" });
    await notesService.getVersions("Crew/Captain.md");
    expect(await decide("restore")).toMatchObject({ state: "restored" });
    await save("Crew/Captain.md", "captain 3");
    expect(await textsOf("Crew/Captain.md")).toEqual(["captain 2", "captain 1"]);
    expect(await textsOf("Crew/Skipper.md")).toEqual([]);
  });

  test("of a folder that was kept half moved takes them along only if it went", async () => {
    await save("Crew/Captain.md", "captain 2");
    await save("Crew/Cook.md", "cook 2");
    await obsidian.behave({ trouble: { move: 2, what: "refuse" } });
    expect(await move("Crew", "Team")).toMatchObject({ state: "needs-recovery" });
    expect(await decide("keep")).toMatchObject({ state: "accepted" });
    const went = (await readdir(at("Team")))[0]!;
    const stayed = (await readdir(at("Crew")))[0]!;
    // Decided once: a note that turns up at the old or new place later changes nothing.
    await writeFile(at(`Crew/${went}`), "new");
    await writeFile(at(`Team/${stayed}`), "new");
    await restart();
    expect(await textsOf(`Team/${went}`)).toHaveLength(1);
    expect(await textsOf(`Crew/${stayed}`)).toHaveLength(1);
    expect(await textsOf(`Crew/${went}`)).toEqual([]);
    expect(await textsOf(`Team/${stayed}`)).toEqual([]);
  });

  test("is not counted again once the clean-up has removed the day of its move", async () => {
    await move("Crew/Captain.md", "Crew/Skipper.md");
    await notesService.getVersions("Crew/Skipper.md");
    await save("Crew/Skipper.md", "captain 2");
    const lines = await logLines();
    const [name] = await readdir(logFolder());
    await writeFile(path.join(logFolder(), name!), `${JSON.stringify(lines.find(line => "id" in line))}\n`);
    const journal = path.join(store(), "operations", (await readdir(path.join(store(), "operations")))[0]!);
    // Finished late on a day whose lines are gone, less than 31 days ago.
    const now = Date.now();
    const finishedAt = new Date(Math.floor(now / 86_400_000) * 86_400_000 - 30 * 86_400_000 - 1).toISOString();
    await writeFile(journal, JSON.stringify({ ...JSON.parse(await readFile(journal, "utf8")) as object, finishedAt }));
    await restart();
    expect(await textsOf("Crew/Skipper.md")).toEqual(["captain 1"]);
    expect((await logLines()).filter(line => "moves" in line)).toEqual([]);
  });

  test("a damaged record of another change does not stop the history", async () => {
    await move("Crew/Cook.md", "Crew/Chef.md");
    const [name] = await readdir(path.join(store(), "operations"));
    await writeFile(path.join(store(), "operations", name!), "{");
    await restart();
    expect((await save("Log.md", "two")).historyProblem).toBeNull();
    expect(await textsOf("Log.md")).toEqual(["[[Captain]]\n"]);
  });
});

test("a version is given out only for its own note, undamaged and as text", async () => {
  await save("Log.md", "two");
  const { id } = (await notesService.getVersions("Log.md")).versions[0]!;
  await expect(notesService.getVersion("Crew/Cook.md", id)).rejects.toMatchObject({ statusCode: 404 });
  await expect(notesService.getVersion("Log.md", "../../x")).rejects.toMatchObject({ statusCode: 404 });
  const objects = path.join(store(), "versions/objects");
  for (const rel of await readdir(objects, { recursive: true })) if (rel.length > 60) await writeFile(path.join(objects, rel), "x");
  await expect(notesService.getVersion("Log.md", id)).rejects.toMatchObject({ statusCode: 422 });
});
