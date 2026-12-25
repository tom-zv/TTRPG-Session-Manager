import { fork } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import fs, { lstat, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { NoteOperationDTO } from "shared/DTO/notes/types.js";
import { installFakeObsidian, type FakeObsidian } from "../../../../tests/support/fakeObsidian.js";
import notesService from "../notesService.js";
import { holdStructure } from "../vaultQueue.js";
import { bridgeTiming } from "./obsidianBridge.js";
import {
  checkConnection, commitOperation as commitMove, getOperations, operationTiming, previewOperation, recoverOperation as recoverMove,
} from "./runner.js";

const serverFolder = path.resolve(import.meta.dirname, "../../../..");
const childFile = path.join(serverFolder, "tests/fixtures/noteOperationChild.ts");
const timing = { operation: { ...operationTiming }, bridge: { ...bridgeTiming } };

let base: string;
let vault: string;
let vaultId: string;
let obsidian: FakeObsidian;

const at = (rel: string) => path.join(vault, ...rel.split("/"));
const read = (rel: string) => readFile(at(rel), "utf8");

async function put(rel: string, content: string | Buffer): Promise<void> {
  await mkdir(path.dirname(at(rel)), { recursive: true });
  await writeFile(at(rel), content);
}

/** Every entry of the vault with the hash of its bytes. */
async function listing(): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  for (const rel of (await readdir(vault, { recursive: true })).sort()) {
    const stats = await lstat(at(rel));
    result[rel] = stats.isFile() ? createHash("sha256").update(await readFile(at(rel))).digest("hex") : "folder";
  }
  return result;
}

const files: Record<string, string | Buffer> = {
  "Crew/Captain.md": "# Captain\n[[Crew/Cook]] ![](../Maps/old%20map.png)\n",
  "Crew/Cook.md": "# Cook\r\n[[Captain]]\r\n",
  "Crew/Deep/Twin.md": "deep\n",
  "Crew/Twin.md": "[[Crew/Deep/Twin]]\n",
  "Crew/face.png": Buffer.from([0x89, 0, 255, 1]),
  "Crew/sheet.pdf": Buffer.from([37, 80, 0, 200]),
  "Maps/old map.png": Buffer.from([1, 2, 3]),
  "Log.md": "---\nlead: \"[[Captain]]\"\n---\n[[Crew/Captain|him]] `[[Captain]]` ![[face.png]]\r\n[[Crew/Twin]] [s](Crew/sheet.pdf)\n",
  "Plain.md": "nothing here\n",
};

beforeEach(async () => {
  base = await fs.realpath(await mkdtemp(path.join(os.tmpdir(), "vault-operations-")));
  vault = path.join(base, "vault");
  for (const [rel, content] of Object.entries(files)) await put(rel, content);
  await mkdir(at("Crew/Empty"));
  await mkdir(path.join(base, "location"));
  obsidian = await installFakeObsidian(path.join(base, "obsidian"), vault);
  vi.stubEnv("NOTES_VAULT_DIR", vault);
  vi.stubEnv("NOTES_BACKUP_DIR", path.join(base, "location"));
  for (const [name, value] of Object.entries(obsidian.env)) vi.stubEnv(name, value);
  vi.spyOn(console, "error").mockImplementation(() => {});
  Object.assign(operationTiming, { verifyMs: 350, pauseMs: 20, quietMs: 20 });
  vaultId = (await notesService.getTree()).vaultId!;
});

afterEach(async () => {
  await settled();
  Object.assign(operationTiming, timing.operation);
  Object.assign(bridgeTiming, timing.bridge);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await rm(base, { recursive: true, force: true });
});

const previewMove = (vault: string, source: string, destination: string) =>
  previewOperation(vault, { kind: "move", source, destination });

/** The last operation once nothing runs any more. */
async function settled(): Promise<NoteOperationDTO | null> {
  return vi.waitFor(async () => {
    const { operation } = await getOperations();
    if (operation?.state === "running") throw new Error("still running");
    return operation;
  }, { timeout: 15_000, interval: 20 });
}

async function move(source: string, destination: string): Promise<NoteOperationDTO> {
  const preview = await previewMove(vaultId, source, destination);
  expect(preview.blockers).toEqual([]);
  expect(await commitMove(vaultId, preview.id)).toMatchObject({ id: preview.id, state: "running" });
  return (await settled())!;
}

const messages = ({ problems }: NoteOperationDTO) => problems.map(({ message }) => message).join("\n");
const blockersOf = async (source = "Crew/Captain.md", destination = "Crew/Skipper.md") =>
  (await previewMove(vaultId, source, destination)).blockers.map(({ message }) => message).join("\n");

describe("a move that works", () => {
  test("a renamed note takes its links along, and everything else keeps its bytes", async () => {
    const before = await listing();
    const done = await move("Crew/Captain.md", "Crew/Skipper.md");
    expect(done).toMatchObject({ state: "verified", filesDone: 1, filesTotal: 1, problems: [], phase: null });
    expect(done.linksChecked).toBeGreaterThan(3);
    expect(await read("Log.md")).toBe(String(files["Log.md"]).replace('"[[Captain]]"', '"[[Skipper]]"').replace("[[Crew/Captain|", "[[Skipper|"));
    const after = await listing();
    expect(await read("Crew/Skipper.md")).toBe(String(files["Crew/Captain.md"]).replace("[[Crew/Cook]]", "[[Cook]]").replace("../Maps/", ""));
    for (const same of ["Plain.md", "Crew/Twin.md", "Crew/face.png"]) expect(after[same]).toBe(before[same]);
    expect(await obsidian.moves()).toEqual([["Crew/Captain.md", "Crew/Skipper.md"]]);
  });

  test("a folder with notes, images, a PDF, an empty folder and two notes of one name", async () => {
    expect(await move("Crew", "Maps/Team")).toMatchObject({ state: "verified", filesTotal: 6, source: "Crew", destination: "Maps/Team" });
    expect(Object.keys(await listing()).filter(name => !name.startsWith(".obsidian"))).toEqual([
      "Log.md", "Maps", "Maps/Team", "Maps/Team/Captain.md", "Maps/Team/Cook.md", "Maps/Team/Deep", "Maps/Team/Deep/Twin.md",
      "Maps/Team/Empty", "Maps/Team/Twin.md", "Maps/Team/face.png", "Maps/Team/sheet.pdf", "Maps/old map.png", "Plain.md",
    ]);
    expect(await read("Log.md")).toContain("[[Maps/Team/Twin]] [s](sheet.pdf)");
    expect(await read("Maps/Team/Twin.md")).toBe("[[Maps/Team/Deep/Twin]]\n");
  });

  test("an image, and a note whose capital letters alone change", async () => {
    expect(await move("Maps/old map.png", "map.png")).toMatchObject({ state: "verified" });
    expect(await read("Crew/Captain.md")).toContain("![](map.png)");
    expect(await move("Crew/Captain.md", "Crew/captain.md")).toMatchObject({ state: "verified" });
    expect(await readdir(at("Crew"))).toContain("captain.md");
  });

  test("a linked note that names the moved one does not spoil the record, so the next move can start", async () => {
    await writeFile(path.join(base, "Outside.md"), "[[Captain]]\n");
    await symlink(path.join(base, "Outside.md"), at("Link.md"));
    expect(await move("Crew/Captain.md", "Maps/Captain.md")).toMatchObject({ state: "verified" });
    expect(await move("Maps/Captain.md", "Crew/Captain.md")).toMatchObject({ state: "verified" });
    expect(await readFile(path.join(base, "Outside.md"), "utf8")).toBe("[[Captain]]\n");
  });

  test("links written after the answer are waited for", async () => {
    await obsidian.behave({ trouble: { move: 1, what: "late" } });
    operationTiming.verifyMs = 5000;
    expect(await move("Crew/Captain.md", "Crew/Skipper.md")).toMatchObject({ state: "verified" });
  });

  test("it starts from a backup that holds the vault as it was", async () => {
    const done = await move("Crew/Captain.md", "Crew/Skipper.md");
    const { backups } = await notesService.listBackups();
    expect(backups).toEqual([expect.objectContaining({ id: done.backupId, contents: expect.objectContaining({ reason: "before-change", files: 9 }) })]);
  });
});

describe("what a preview needs", () => {
  test("a missing piece of the setup is a blocker with its own reason, and Obsidian is not asked", async () => {
    await obsidian.behave({ connection: "asked" });
    vi.stubEnv("NOTES_BACKUP_DIR", "");
    expect(await blockersOf()).toContain("A backup is made before anything is moved");
    vi.stubEnv("NOTES_BACKUP_DIR", path.join(base, "location"));
    vi.stubEnv("NOTES_OBSIDIAN_CLI", "");
    expect(await blockersOf()).toContain("NOTES_OBSIDIAN_CLI");
    vi.stubEnv("NOTES_OBSIDIAN_CLI", path.join(base, "missing"));
    expect(await blockersOf()).toContain("cannot be found");
    expect((await getOperations()).setupProblems).toEqual([expect.stringContaining("cannot be found")]);
    vi.stubEnv("NOTES_OBSIDIAN_CLI", obsidian.env.NOTES_OBSIDIAN_CLI);
    await writeFile(at(".obsidian/app.json"), "{}");
    expect(await blockersOf()).toContain("Automatically update internal links");
    await writeFile(at(".obsidian/app.json"), JSON.stringify({ alwaysUpdateLinks: true, newLinkFormat: "relative" }));
    expect(await blockersOf()).toContain("relative paths");
  });

  test("an Obsidian that does not answer, or has another vault, is a blocker and a failed connection", async () => {
    const both = async (reason: string) => {
      expect(await blockersOf()).toContain(reason);
      expect((await checkConnection(vaultId)).problem).toContain(reason);
    };
    expect(await checkConnection(vaultId)).toEqual({ problem: null });
    await obsidian.behave({ reportedPath: base });
    await both("another vault");
    await obsidian.behave({ connection: "Vault not found." });
    await both("does not know the vault");
    await obsidian.behave({ connection: "Command line interface is not enabled. Please turn it on in Settings > General > Advanced." });
    await both("Turn on the command line interface");
    await obsidian.behave({ connection: "Opened info=path" });
    await both("does not understand");
    bridgeTiming.connectMs = 300;
    await obsidian.behave({ connection: "hang" });
    await both("does not answer");
    expect(await obsidian.moves()).toEqual([]);
  });

  test("only the real files count: a note with a BOM, one in another encoding, hidden and linked entries", async () => {
    await put("Bom.md", "\uFEFF[[Captain]]\n");
    expect(await blockersOf()).toContain("Bom.md starts with a byte order mark");
    await put("Bom.md", "\uFEFF[[Crew/Captain]]\n");
    expect(await blockersOf("Bom.md", "Bomb.md")).toContain("byte order mark");
    await put("Bom.md", Buffer.from([0xe9, ...Buffer.from("[[Captain]]")]));
    expect(await blockersOf()).toContain("Bom.md is not saved as UTF-8");
    await put("Bom.md", "[[Captain]]".padEnd(1024 * 1024 + 1));
    expect(await blockersOf()).toContain("Bom.md is too large");
    await rm(at("Bom.md"));
    await put("Crew/.hidden", "x");
    await symlink(at("Plain.md"), at("Crew/Linked.md"));
    expect(await blockersOf("Crew", "Team")).toMatch(/Crew\/\.hidden[^]*Crew\/Linked\.md|Crew\/Linked\.md[^]*Crew\/\.hidden/);
    await rm(at("Crew/Linked.md"));
    await symlink(at("Maps"), at("Elsewhere"));
    expect(await blockersOf()).toContain("links to other folders (Elsewhere)");
  });
});

describe("a commit", () => {
  test("sent twice runs once, and later still answers how it went", async () => {
    const { id } = await previewMove(vaultId, "Crew/Captain.md", "Crew/Skipper.md");
    const [one, two] = await Promise.all([commitMove(vaultId, id), commitMove(vaultId, id)]);
    expect([one.id, two.id, one.state, two.state]).toEqual([id, id, "running", "running"]);
    await settled();
    expect(await commitMove(vaultId, id)).toMatchObject({ id, state: "verified" });
    expect(await obsidian.moves()).toHaveLength(1);
  });

  test("is refused when an affected file changed, a blocker is there, or nobody saw the preview", async () => {
    const before = await listing();
    const stale = await previewMove(vaultId, "Crew/Captain.md", "Crew/Skipper.md");
    await put("Log.md", "[[Captain]] is new here\n");
    await expect(commitMove(vaultId, stale.id)).rejects.toMatchObject({ statusCode: 409, body: { code: "look-again" } });
    await put("Log.md", files["Log.md"]!);
    const refused = await previewMove(vaultId, "Crew/Captain.md", "Crew/Cook.md");
    await expect(commitMove(vaultId, refused.id)).rejects.toMatchObject({ statusCode: 409, body: { code: "blocked" } });
    await expect(commitMove(vaultId, "../../x")).rejects.toMatchObject({ statusCode: 409, body: { code: "look-again" } });
    await expect(commitMove("0".repeat(64), stale.id)).rejects.toMatchObject({ statusCode: 412 });
    expect(await listing()).toEqual(before);
    expect(await obsidian.moves()).toEqual([]);
  });

  test("is refused when a file changes while the backup is made", async () => {
    const { id } = await previewMove(vaultId, "Crew/Captain.md", "Crew/Skipper.md");
    const realRename = fs.rename.bind(fs);
    vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
      await realRename(from, to);
      if (/Z-[0-9a-f]{64}\.json$/.test(String(to))) await put("Log.md", "[[Captain]] just now\n");
    });
    await expect(commitMove(vaultId, id)).rejects.toMatchObject({ statusCode: 409, body: { code: "look-again" } });
    expect(await read("Log.md")).toBe("[[Captain]] just now\n");
    expect(await obsidian.moves()).toEqual([]);
  });

  test.each<[string, string, string, RegExp, [string, string]]>([
    ["a link gets another meaning before the backup", "Crew/Captain.md", "Maps/Chart.md", /objects/, ["Maps/New.md", "[[Chart]]\n"]],
    ["a hidden file comes into the folder before the backup", "Crew", "Team", /objects/, ["Crew/.hidden", "x"]],
    ["an unrelated file is edited right after the backup", "Crew/Captain.md", "Crew/Skipper.md", /Z-[0-9a-f]{64}\.json$/, ["Plain.md", "edited\n"]],
  ])("is refused when %s", async (_, source, destination, moment, [file, content]) => {
    // Two notes of the new name, so that a link beside one of them means that one.
    await put("Chart.md", "");
    const { id, blockers } = await previewMove(vaultId, source, destination);
    expect(blockers).toEqual([]);
    const realRename = fs.rename.bind(fs);
    let isDone = false;
    vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
      await realRename(from, to);
      if (isDone || !moment.test(String(to))) return;
      isDone = true;
      await put(file, content);
    });
    await expect(commitMove(vaultId, id)).rejects.toMatchObject({ statusCode: 409, body: { code: "look-again" } });
    expect(isDone).toBe(true);
    expect(await obsidian.moves()).toEqual([]);
  });

  test("that is refused late refuses the same request sent twice", async () => {
    const { id } = await previewMove(vaultId, "Crew/Captain.md", "Crew/Skipper.md");
    await put("Log.md", "[[Captain]] is new here\n");
    const answers = await Promise.allSettled([commitMove(vaultId, id), commitMove(vaultId, id)]);
    expect(answers.map(({ status }) => status)).toEqual(["rejected", "rejected"]);
  });

  test("while it runs a save and a backup are refused with a code, and reading goes on", async () => {
    await obsidian.behave({ trouble: { move: 1, what: "hang" } });
    bridgeTiming.moveMs = 1000;
    const { id } = await previewMove(vaultId, "Crew/Captain.md", "Crew/Skipper.md");
    await commitMove(vaultId, id);
    const note = await notesService.getNote("Plain.md");
    await expect(notesService.saveNote("Plain.md", "mine\n", note.hash)).rejects.toMatchObject({ statusCode: 409, body: { code: "vault-busy" } });
    await expect(notesService.takeBackup(vaultId)).rejects.toMatchObject({ statusCode: 409, body: { code: "vault-busy" } });
    expect((await getOperations()).operation).toMatchObject({ id, state: "running", phase: "moving", filesDone: 0, filesTotal: 1 });
    await settled();
    expect((await notesService.saveNote("Plain.md", "mine\n", note.hash)).content).toBe("mine\n");
  });
});

describe("a move that goes wrong", () => {
  test.each([
    ["refuse", "Crew", "Team"], ["die", "Crew", "Team"], ["hang", "Crew", "Team"], ["lie", "Crew/Captain.md", "Crew/Skipper.md"],
  ] as const)("nothing moved (%s): failed, and the vault is as it was", async (what, source, destination) => {
    await obsidian.behave({ trouble: { move: 1, what } });
    bridgeTiming.moveMs = 400;
    const before = await listing();
    const done = await move(source, destination);
    expect(done).toMatchObject({ state: "failed", problems: [] });
    expect(done.message).toContain("Nothing was changed");
    expect(await listing()).toEqual(before);
    // It does not stand in the way of the next one.
    await obsidian.behave({});
    expect(await move("Crew", "Team")).toMatchObject({ state: "verified" });
  });

  test.each([
    ["refuse", 3], ["die", 3], ["stop-half-way", 1], ["stop-half-way", 3],
  ] as const)("stopped half way (%s at move %i): it says so, blocks the next one, and all can be put back", async (what, nth) => {
    await obsidian.behave({ trouble: { move: nth, what } });
    const before = await listing();
    const stopped = await move("Crew", "Maps/Team");
    expect(stopped).toMatchObject({ state: "needs-recovery" });
    expect(stopped.message).toContain("The rest was not started");
    expect(stopped.problems.length).toBeGreaterThan(0);
    expect(await blockersOf("Plain.md", "Other.md")).toContain("waits for you");
    expect((await notesService.createNote("Meanwhile.md", vaultId)).path).toBe("Meanwhile.md");
    await rm(at("Meanwhile.md"));

    expect(await recoverMove(vaultId, stopped.id, "check")).toMatchObject({ state: "needs-recovery" });
    expect(await recoverMove(vaultId, stopped.id, "restore")).toMatchObject({ state: "restored", problems: [] });
    expect(await listing()).toEqual(before);
    expect(await blockersOf("Plain.md", "Other.md")).toBe("");
  });

  test("damage in a file that has nothing to do with it is found and put back", async () => {
    await obsidian.behave({ trouble: { move: 1, what: "write", files: { "Plain.md": "oops" } } });
    const before = await listing();
    const done = await move("Crew/Captain.md", "Crew/Skipper.md");
    expect(done.state).toBe("needs-recovery");
    expect(messages(done)).toContain("Plain.md was changed, though nothing in it had to");
    expect(await recoverMove(vaultId, done.id, "restore")).toMatchObject({ state: "restored" });
    expect(await listing()).toEqual(before);
  });

  test("a rewritten note with other text is found, also when Obsidian never answered", async () => {
    const wrong = String(files["Log.md"]).replaceAll("[[Crew/Captain", "[[Skipper").replace('"[[Captain]]"', '"[[Skipper]]"').replace("\r\n", "\n");
    await obsidian.behave({ trouble: { move: 1, what: "write", files: { "Log.md": wrong } } });
    const done = await move("Crew/Captain.md", "Crew/Skipper.md");
    expect(messages(done)).toContain("Log.md was changed in more than its links");
    await recoverMove(vaultId, done.id, "restore");
    await obsidian.behave({ trouble: { move: 2, what: "hang-after" } });
    bridgeTiming.moveMs = 500;
    // The move worked all the same, and that is what counts.
    expect(await move("Crew/Captain.md", "Crew/Skipper.md")).toMatchObject({ state: "verified" });
  });

  test("Check again sees what was mended meanwhile, and Keep as it is lists what stays broken", async () => {
    await obsidian.behave({ trouble: { move: 1, what: "stop-half-way" } });
    const first = await move("Crew/Captain.md", "Crew/Skipper.md");
    expect(first.state).toBe("needs-recovery");
    const kept = await recoverMove(vaultId, first.id, "keep");
    expect(kept).toMatchObject({ state: "accepted", problems: [{ links: expect.arrayContaining([expect.objectContaining({ path: "Log.md" })]) }] });

    await obsidian.behave({ trouble: { move: 2, what: "stop-half-way" } });
    const second = await move("Maps/old map.png", "Maps/new map.png");
    expect(second.state).toBe("needs-recovery");
    await put("Crew/Skipper.md", (await read("Crew/Skipper.md")).replace("../Maps/old%20map.png", "../Maps/new%20map.png") + "More text\n");
    expect(await recoverMove(vaultId, second.id, "check")).toMatchObject({ state: "verified" });
  });

  test("Put back leaves newer edits and other files alone, names them, and works again once they are out of the way", async () => {
    await obsidian.behave({ trouble: { move: 4, what: "refuse" } });
    const before = await listing();
    const stopped = await move("Crew", "Team");
    const edited = (await read("Log.md")) + "my edit\n";
    await put("Log.md", edited);
    await put("Crew/Captain.md", "somebody's new note\n");
    const partly = await recoverMove(vaultId, stopped.id, "restore");
    expect(partly).toMatchObject({ state: "needs-recovery" });
    expect(messages(partly)).toContain("Log.md was changed since");
    expect(messages(partly)).toContain("there is another file at Crew/Captain.md");
    expect([await read("Log.md"), await read("Crew/Captain.md")]).toEqual([edited, "somebody's new note\n"]);
    expect(await read("Team/Captain.md")).toContain("# Captain");

    await rm(at("Crew/Captain.md"));
    await put("Log.md", files["Log.md"]!);
    expect(await recoverMove(vaultId, stopped.id, "restore")).toMatchObject({ state: "restored", problems: [] });
    expect(await listing()).toEqual(before);
    // Even the edit that was replaced by hand is in the backup made before Put back.
    expect((await notesService.listBackups()).backups.length).toBeGreaterThanOrEqual(3);
  });
});

describe("an operation ends as undone only when the vault is as it was", () => {
  /** Obsidian hangs without moving anything, and `change` happens meanwhile. */
  async function hangsWhile(source: string, destination: string, change: () => Promise<void>): Promise<NoteOperationDTO> {
    await obsidian.behave({ trouble: { move: 1, what: "hang" } });
    bridgeTiming.moveMs = 400;
    const { id, blockers } = await previewMove(vaultId, source, destination);
    expect(blockers).toEqual([]);
    await commitMove(vaultId, id);
    await change();
    return (await settled())!;
  }

  test("damage beside a move that did not happen stays a problem until it is mended", async () => {
    const stopped = await hangsWhile("Crew/Captain.md", "Crew/Skipper.md", () => put("Plain.md", "oops"));
    expect(stopped).toMatchObject({ state: "needs-recovery", problems: [{ message: "Plain.md has another content than before" }] });
    expect(await recoverMove(vaultId, stopped.id, "check")).toMatchObject({ state: "needs-recovery", problems: [{ message: expect.stringContaining("Plain.md") }] });
    await put("Plain.md", files["Plain.md"]!);
    // Written after the trouble, so it is somebody's own.
    await put("Later.md", "mine");
    expect(await recoverMove(vaultId, stopped.id, "check")).toMatchObject({ state: "restored", problems: [{ message: "Later.md was not there before" }] });
  });

  test("a file that nobody asked for keeps Put back from being called complete", async () => {
    await obsidian.behave({ trouble: { move: 6, what: "write", files: { "Team/Stray.txt": "?" } } });
    const before = await listing();
    const stopped = await move("Crew", "Team");
    const partly = await recoverMove(vaultId, stopped.id, "restore");
    expect(partly.state).toBe("needs-recovery");
    expect(messages(partly).split("\n")).toEqual(["Team/Stray.txt was not there before", "The folder Team was not there before"]);
    // What is back is in use again: an edit of it is not undone by the next Put back.
    await put("Log.md", "edited since\n");
    await rm(at("Team/Stray.txt"));
    const done = await recoverMove(vaultId, stopped.id, "restore");
    expect(done).toMatchObject({ state: "restored", problems: [{ message: "Log.md has another content than before" }] });
    expect(await listing()).toEqual({ ...before, "Log.md": createHash("sha256").update("edited since\n").digest("hex") });
  });

  test("the only file of a vault comes back, although the empty vault cannot be backed up", async () => {
    for (const name of ["Crew", "Maps", "Log.md"]) await rm(at(name), { recursive: true });
    const stopped = await hangsWhile("Plain.md", "Other.md", () => rm(at("Plain.md")));
    expect(stopped.state).toBe("needs-recovery");
    expect(await recoverMove(vaultId, stopped.id, "restore")).toMatchObject({ state: "restored", problems: [] });
    expect(await read("Plain.md")).toBe(files["Plain.md"]);
  });

  test("capital letters are put back on a drive that ignores them and has no hard links", async () => {
    await obsidian.behave({ trouble: { move: 1, what: "write", files: { "Plain.md": "oops" } } });
    const before = await listing();
    const stopped = await move("Crew/Captain.md", "Crew/captain.md");
    vi.spyOn(fs, "link").mockRejectedValue(Object.assign(new Error("no links here"), { code: "EPERM" }));
    const realLstat = fs.lstat.bind(fs);
    vi.spyOn(fs, "lstat").mockImplementation((async (file: string, options?: { bigint: true }) => {
      try {
        return await realLstat(file, options);
      } catch (err) {
        // The other spelling of a file that is there. Such drives often give no identity.
        const name = (await readdir(path.dirname(file))).find(entry => entry.toLowerCase() === path.basename(file).toLowerCase());
        if (name === undefined) throw err;
        return Object.assign(await realLstat(path.join(path.dirname(file), name), options), options && { ino: 0n });
      }
    }) as typeof fs.lstat);
    expect(await recoverMove(vaultId, stopped.id, "restore")).toMatchObject({ state: "restored", problems: [] });
    expect(await listing()).toEqual(before);
  });
});

describe("the backup made before the change is gone or damaged", () => {
  const store = () => path.join(base, "location/vaults", vaultId);
  async function trouble(): Promise<NoteOperationDTO> {
    await obsidian.behave({ trouble: { move: 6, what: "write", files: { "Plain.md": "oops", "Team/face.png": "oops" } } });
    return move("Crew", "Team");
  }

  test.each<[string, () => Promise<void>]>([
    ["its list", () => rm(path.join(store(), "backups"), { recursive: true })],
    ["all it holds", () => rm(path.join(store(), "objects"), { recursive: true })],
  ])("without %s nothing is put back, and Keep as it is still ends it", async (_, spoil) => {
    const { id } = await trouble();
    await spoil();
    const before = await listing();
    for (const action of ["restore", "check"] as const) {
      await expect(recoverMove(vaultId, id, action)).rejects.toMatchObject({ statusCode: 422, message: expect.stringContaining("missing or damaged") });
    }
    expect(await listing()).toEqual(before);
    expect((await getOperations()).operation).toMatchObject({ state: "needs-recovery" });
    expect(await recoverMove(vaultId, id, "keep")).toMatchObject({ state: "accepted", problems: [{ message: expect.stringContaining("not known which links") }] });
    await obsidian.behave({});
    expect(await blockersOf("Plain.md", "Other.md")).toBe("");
  });

  test("one damaged image stops Put back before the first file changes", async () => {
    const { id } = await trouble();
    const hash = createHash("sha256").update(files["Crew/face.png"]!).digest("hex");
    await writeFile(path.join(store(), "objects", hash.slice(0, 2), hash), "rotten");
    const before = await listing();
    await expect(recoverMove(vaultId, id, "restore")).rejects.toMatchObject({ statusCode: 422, message: expect.stringContaining("nothing was put back") });
    expect(await listing()).toEqual(before);
  });
});

describe("a server killed in the middle", { timeout: 60_000 }, () => {
  async function killedAt(pauseAt: string, env: Record<string, string> = { SOURCE: "Crew", DESTINATION: "Maps/Team" }, whileItRuns = async () => {}): Promise<void> {
    const child = fork(childFile, { cwd: serverFolder, execArgv: ["--import", "tsx"], env: { ...process.env, PAUSE_AT: pauseAt, ...env } });
    const [message] = await Promise.race([once(child, "message"), once(child, "exit")]);
    expect(message).toBe("paused");
    await whileItRuns();
    child.kill("SIGKILL");
    expect(await once(child, "exit")).toEqual([null, "SIGKILL"]);
  }

  test("before the first move: nothing happened, and the new folders are gone again", async () => {
    const before = await listing();
    await killedAt("first move", undefined, async () => {
      // Another process must not judge what this one still does.
      expect((await getOperations()).operation).toMatchObject({ state: "running" });
      expect(await blockersOf("Plain.md", "Other.md")).toContain("Another server");
    });
    expect(await settled()).toMatchObject({ state: "failed", problems: [] });
    expect(await listing()).toEqual(before);
  });

  test("while an AI agent works in the vault it is only looked at, and judged afterwards", async () => {
    await killedAt("first move");
    const release = holdStructure();
    try {
      expect((await getOperations()).operation).toMatchObject({ state: "running" });
      expect(await blockersOf("Plain.md", "Other.md")).toContain("Stop the answer first");
      expect((await getOperations()).operation).toMatchObject({ state: "running" });
    } finally {
      release();
    }
    expect(await settled()).toMatchObject({ state: "failed" });
  });

  test("before the new folder of an empty one is made: the old one stays", async () => {
    const before = await listing();
    await killedAt("first move", { SOURCE: "Crew/Empty", DESTINATION: "Maps/Empty" });
    expect(await settled()).toMatchObject({ state: "failed", problems: [] });
    expect(await listing()).toEqual(before);
  });

  test("an empty folder that is gone is not called unmoved, and Put back makes it again", async () => {
    const before = await listing();
    await killedAt("first move", { SOURCE: "Crew/Empty", DESTINATION: "Maps/Empty" });
    await rm(at("Crew/Empty"), { recursive: true });
    const stopped = (await settled())!;
    expect(stopped).toMatchObject({ state: "needs-recovery", problems: [{ message: "The folder Crew/Empty is not there" }] });
    expect(await recoverMove(vaultId, stopped.id, "check")).toMatchObject({ state: "needs-recovery" });
    expect(await recoverMove(vaultId, stopped.id, "restore")).toMatchObject({ state: "restored", problems: [] });
    expect(await listing()).toEqual(before);
  });

  test("another file changed: an edit while Obsidian was never asked, else a problem", async () => {
    const operations = path.join(base, "location/vaults", vaultId, "operations");
    const stopAndEdit = async (step: string) => {
      await killedAt("first move");
      await put("Plain.md", step);
      const file = path.join(operations, (await readdir(operations)).sort().at(-1)!);
      const journal = JSON.parse(await readFile(file, "utf8"));
      journal.moves[0].step = step;
      await writeFile(file, JSON.stringify(journal));
      return settled();
    };
    const problems = [{ message: "Plain.md has another content than before", links: [] }];
    expect(await stopAndEdit("waiting")).toMatchObject({ state: "failed", problems });
    expect(await stopAndEdit("sent")).toMatchObject({ state: "needs-recovery", problems });
  });

  test("and its backup is gone: it waits for an answer, and Keep as it is is one", async () => {
    await killedAt("second move");
    await rm(path.join(base, "location/vaults", vaultId, "backups"), { recursive: true });
    const stopped = (await settled())!;
    expect(stopped).toMatchObject({ state: "needs-recovery", problems: [{ message: expect.stringContaining("missing or damaged") }] });
    expect(await recoverMove(vaultId, stopped.id, "keep")).toMatchObject({ state: "accepted" });
  });

  test("after the last move: the disk says that it worked", async () => {
    await killedAt("verification");
    expect(await settled()).toMatchObject({ state: "verified", problems: [] });
    expect(Object.keys(await listing())).not.toContain("Crew");
  });

  test("between two moves, and again during Put back: everything comes back", async () => {
    const before = await listing();
    await killedAt("second move");
    const stopped = (await settled())!;
    expect(stopped).toMatchObject({ state: "needs-recovery" });
    await killedAt("", { RESTORE: stopped.id });
    expect(await getOperations()).toMatchObject({ operation: { id: stopped.id, state: "needs-recovery" } });
    expect(await recoverMove(vaultId, stopped.id, "restore")).toMatchObject({ state: "restored" });
    expect(await listing()).toEqual(before);
  });

  test("an edit made while no server ran survives Put back", async () => {
    const before = await listing();
    await killedAt("second move");
    const edited = (await read("Log.md")) + "written in Obsidian\n";
    await put("Log.md", edited);
    const stopped = (await settled())!;
    const partly = await recoverMove(vaultId, stopped.id, "restore");
    expect(partly.state).toBe("needs-recovery");
    expect(messages(partly)).toContain("Log.md holds changes that may be yours");
    expect(await listing()).toEqual({ ...before, "Log.md": createHash("sha256").update(edited).digest("hex") });
  });
});
