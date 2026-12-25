import { fork } from "node:child_process";
import { once } from "node:events";
import fs, { lstat, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { NoteOperationDTO } from "shared/DTO/notes/types.js";
import { corpusWithMira, linkCorpus } from "../../../../tests/fixtures/noteLinkCorpus.js";
import { installFakeObsidian } from "../../../../tests/support/fakeObsidian.js";
import notesService from "../notesService.js";
import { checkConnection, commitOperation, getOperations, operationTiming, previewOperation, recoverOperation } from "./runner.js";

const serverFolder = path.resolve(import.meta.dirname, "../../../..");
const childFile = path.join(serverFolder, "tests/fixtures/noteOperationChild.ts");
const timing = { ...operationTiming };
type Files = Record<string, string | Buffer>;

let base: string;
let vault: string;
let vaultId: string;

const at = (rel: string) => path.join(vault, ...rel.split("/"));
const read = (rel: string) => readFile(at(rel), "utf8");
async function put(rel: string, content: string | Buffer): Promise<void> {
  await mkdir(path.dirname(at(rel)), { recursive: true });
  await writeFile(at(rel), content);
}

/** Every file with its bytes, and every folder. */
async function listing(): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  for (const rel of (await readdir(vault, { recursive: true })).sort()) {
    result[rel] = (await lstat(at(rel))).isFile() ? (await readFile(at(rel))).toString("latin1") : "folder";
  }
  return result;
}
const contentsOf = (files: Files) => Object.fromEntries(Object.entries(files).map(([rel, content]) => [rel, Buffer.from(content).toString("latin1")]));
const filesOnly = async () => Object.fromEntries(Object.entries(await listing()).filter(([, content]) => content !== "folder"));

beforeEach(async () => {
  base = await fs.realpath(await mkdtemp(path.join(os.tmpdir(), "vault-app-moves-")));
  vault = path.join(base, "vault");
  for (const [rel, content] of Object.entries(linkCorpus)) await put(rel, content);
  await mkdir(at("Crew/Empty"));
  await mkdir(path.join(base, "location"));
  vi.stubEnv("NOTES_VAULT_DIR", vault);
  vi.stubEnv("NOTES_BACKUP_DIR", path.join(base, "location"));
  vi.stubEnv("NOTES_MOVE_WITH", "app");
  vi.stubEnv("NOTES_OBSIDIAN_CLI", "");
  vi.stubEnv("NOTES_OBSIDIAN_VAULT", "");
  vi.spyOn(console, "error").mockImplementation(() => {});
  Object.assign(operationTiming, { quietMs: 20 });
  vaultId = (await notesService.getTree()).vaultId!;
});

afterEach(async () => {
  await settled();
  Object.assign(operationTiming, timing);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await rm(base, { recursive: true, force: true });
});

async function settled(): Promise<NoteOperationDTO | null> {
  return vi.waitFor(async () => {
    const { operation } = await getOperations();
    if (operation?.state === "running") throw new Error("still running");
    return operation;
  }, { timeout: 15_000, interval: 20 });
}
const look = (source: string, destination: string) => previewOperation(vaultId, { kind: "move", source, destination });
async function move(source: string, destination: string): Promise<NoteOperationDTO> {
  const preview = await look(source, destination);
  expect(preview.blockers).toEqual([]);
  await commitOperation(vaultId, preview.id);
  return (await settled())!;
}
const rename = () => move("Crew/Captain.md", "Crew/Mira.md");
const recover = (operation: NoteOperationDTO, action: "check" | "restore" | "keep") => recoverOperation(vaultId, operation.id, action);
const messages = ({ problems }: NoteOperationDTO) => problems.map(({ message }) => message).join("\n");

describe("a move by the app", () => {
  test("renames a note without Obsidian: its links follow, and every other byte of the vault stays", async () => {
    expect(await getOperations()).toMatchObject({ mover: "app", setupProblems: [] });
    expect(await rename()).toMatchObject({ state: "verified", filesDone: 1, problems: [] });
    expect(await filesOnly()).toEqual(contentsOf(corpusWithMira));
  });

  test("takes a folder along with everything in it, and back again", async () => {
    const before = await listing();
    expect(await move("Crew", "Maps/Team")).toMatchObject({ state: "verified", problems: [] });
    expect(Object.keys(await listing())).toEqual(expect.arrayContaining(["Maps/Team/Empty", "Maps/Team/Deep/Orders (old).md", "Maps/Team/face é.png"]));
    expect(await readdir(vault)).not.toContain("Crew");
    expect(await move("Maps/Team", "Crew")).toMatchObject({ state: "verified" });
    expect(Object.keys(await listing())).toEqual(Object.keys(before));
    expect(await read("Properties.md")).toBe(linkCorpus["Properties.md"]);
  });

  test("goes on beside a linked folder, which it never enters", async () => {
    await mkdir(path.join(base, "elsewhere"));
    await writeFile(path.join(base, "elsewhere/Other.md"), "[[Captain]]");
    await symlink(path.join(base, "elsewhere"), at("Elsewhere"));
    expect(await rename()).toMatchObject({ state: "verified" });
    expect(await readFile(path.join(base, "elsewhere/Other.md"), "utf8")).toBe("[[Captain]]");
  });

  test("works on a drive that ignores capital letters and has no hard links", async () => {
    vi.spyOn(fs, "link").mockRejectedValue(Object.assign(new Error("no links here"), { code: "EPERM" }));
    expect(await move("Crew/Captain.md", "Crew/captain.md")).toMatchObject({ state: "verified" });
    expect(await readdir(at("Crew"))).toContain("captain.md");
  });
});

describe("the setting", () => {
  test("a value nobody knows is named, and moves nothing", async () => {
    vi.stubEnv("NOTES_MOVE_WITH", "finder");
    expect(await getOperations()).toMatchObject({ mover: null, setupProblems: [expect.stringContaining("“finder”")] });
    const { blockers, id } = await look("Plain.md", "Other.md");
    expect(blockers[0]!.message).toContain("NOTES_MOVE_WITH");
    await expect(commitOperation(vaultId, id)).rejects.toMatchObject({ statusCode: 409 });
  });

  test("Obsidian is not asked, also when it is set up and an old page wants the connection tested", async () => {
    const obsidian = await installFakeObsidian(path.join(base, "obsidian"), vault);
    for (const [name, value] of Object.entries(obsidian.env)) vi.stubEnv(name, value);
    await obsidian.behave({ connection: "asked" });
    expect((await checkConnection(vaultId)).problem).toContain("without Obsidian");
    expect(await rename()).toMatchObject({ state: "verified" });
    expect(await obsidian.moves()).toEqual([]);
  });

  test("a preview made for the other one has to be looked at again", async () => {
    const { id } = await look("Crew/Captain.md", "Crew/Mira.md");
    const obsidian = await installFakeObsidian(path.join(base, "obsidian"), vault);
    for (const [name, value] of Object.entries({ ...obsidian.env, NOTES_MOVE_WITH: "obsidian" })) vi.stubEnv(name, value);
    await expect(commitOperation(vaultId, id)).rejects.toMatchObject({ body: { code: "look-again" } });
    expect(await obsidian.moves()).toEqual([]);
  });
});

/** Runs `act` once, right before the app gives a finished text to the nth file. */
function beforeRewrite(nth: number, act: () => Promise<void>): void {
  const realRename = fs.rename.bind(fs);
  let count = 0;
  vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
    if (String(to).startsWith(vault + path.sep) && ++count === nth) await act();
    return realRename(from, to);
  });
}

test("a move that Obsidian began is judged by Obsidian's rules after the switch, also when its record names nobody", async () => {
  for (const name of await readdir(vault)) await rm(at(name), { recursive: true });
  for (const [rel, content] of Object.entries({ "Rules/Rules.pdf": "pdf", "Log.md": "[[Rules.pdf]]\n", "Plain.md": "nothing\n" })) await put(rel, content);
  const obsidian = await installFakeObsidian(path.join(base, "obsidian"), vault);
  for (const [name, value] of Object.entries({ ...obsidian.env, NOTES_MOVE_WITH: "" })) vi.stubEnv(name, value);
  operationTiming.verifyMs = 300;
  await obsidian.behave({ trouble: { move: 1, what: "write", files: { "Plain.md": "oops" } } });
  const before = await listing();
  const stopped = await move("Rules/Rules.pdf", "Rules/House.pdf");
  expect(stopped.state).toBe("needs-recovery");
  const record = path.join(base, "location/vaults", vaultId, "operations", `${stopped.id}.json`);
  const { mover, ...old } = JSON.parse(await readFile(record, "utf8")) as Record<string, unknown>;
  expect(mover).toBe("obsidian");
  await writeFile(record, JSON.stringify(old));
  vi.stubEnv("NOTES_MOVE_WITH", "app");
  // What Obsidian changed beside the move is its damage. The app would take it for somebody's edit.
  expect(await recover(stopped, "restore")).toMatchObject({ state: "restored", problems: [] });
  expect(await listing()).toEqual(before);
});

describe("somebody else writes meanwhile", () => {
  test("an edit of a file that comes later stops the move and survives Put back", async () => {
    const before = await listing();
    const edited = `${String(linkCorpus["Table.md"])}mine\n`;
    beforeRewrite(2, () => put("Table.md", edited));
    const stopped = await rename();
    expect(stopped).toMatchObject({ state: "needs-recovery", message: expect.stringContaining("Table.md was changed just now") });
    expect(await read("Table.md")).toBe(edited);
    const partly = await recover(stopped, "restore");
    expect(messages(partly)).toContain("Table.md holds changes that may be yours");
    expect(await listing()).toEqual({ ...before, "Table.md": edited });
  });

  test("an edit of a file outside the move stays, and Check again then counts the move as done", async () => {
    beforeRewrite(2, () => put("Plain.md", "mine\n"));
    const stopped = await rename();
    expect(messages(stopped)).toContain("Plain.md was changed");
    expect(await recover(stopped, "check")).toMatchObject({ state: "verified" });
    expect(await filesOnly()).toEqual(contentsOf({ ...corpusWithMira, "Plain.md": "mine\n" }));
  });

  test("an edit outside the move does not keep Put back from ending it", async () => {
    const before = await listing();
    beforeRewrite(2, () => put("Plain.md", "mine\n"));
    expect(await recover(await rename(), "restore")).toMatchObject({ state: "restored", problems: [{ message: expect.stringContaining("Plain.md") }] });
    expect(await listing()).toEqual({ ...before, "Plain.md": "mine\n" });
  });

  test("an edit before the first step ends the move with nothing done", async () => {
    const before = await listing();
    const realLink = fs.link.bind(fs);
    const { id } = await look("Crew", "Maps/Team");
    const realMkdir = fs.mkdir.bind(fs);
    vi.spyOn(fs, "mkdir").mockImplementation((async (target: string, options?: object) => {
      if (target === at("Maps/Team")) await put("Crew/Captain.md", "mine\n");
      return realMkdir(target, options);
    }) as typeof fs.mkdir);
    vi.spyOn(fs, "link").mockImplementation(realLink);
    await commitOperation(vaultId, id);
    expect(await settled()).toMatchObject({ state: "failed", message: expect.stringContaining("Crew/Captain.md was changed just now"), problems: [{ message: expect.stringContaining("Crew/Captain.md") }] });
    expect(await listing()).toEqual({ ...before, "Crew/Captain.md": "mine\n" });
  });

  test("a file that comes to the new name is not written over", async () => {
    const before = await listing();
    const realLink = fs.link.bind(fs);
    vi.spyOn(fs, "link").mockImplementation(async (from, to) => {
      if (to === at("Crew/Mira.md")) await put("Crew/Mira.md", "theirs\n");
      return realLink(from, to);
    });
    const stopped = await rename();
    expect(stopped.message).toContain("something at Crew/Mira.md");
    expect(await listing()).toEqual({ ...before, "Crew/Mira.md": "theirs\n" });
  });
});

describe("a file that is replaced between getting its new name and losing the old one", () => {
  /** Saves `text` at the old name as editors do, by a finished file, once the new name `to` is there. */
  function replaceAfterLink(to: string, text: string): void {
    const realLink = fs.link.bind(fs);
    let isDone = false;
    vi.spyOn(fs, "link").mockImplementation(async (from, target) => {
      await realLink(from, target);
      if (isDone || target !== at(to)) return;
      isDone = true;
      await writeFile(path.join(base, "saved"), text);
      await fs.rename(path.join(base, "saved"), from);
    });
  }

  test("stays, and a move of only that file ends with nothing done", async () => {
    const before = await listing();
    replaceAfterLink("Crew/Mira.md", "theirs\n");
    const failed = await rename();
    expect(failed).toMatchObject({ state: "failed", message: expect.stringContaining("Crew/Captain.md was changed just now") });
    expect(messages(failed)).toContain("Crew/Captain.md");
    expect(await listing()).toEqual({ ...before, "Crew/Captain.md": "theirs\n" });
  });

  test("stays during Put back too, which then says so", async () => {
    const before = await listing();
    beforeRewrite(1, () => Promise.reject(new Error("no")));
    const stopped = await rename();
    expect(stopped.state).toBe("needs-recovery");
    replaceAfterLink("Crew/Captain.md", "theirs\n");
    const partly = await recover(stopped, "restore");
    expect(partly.state).toBe("needs-recovery");
    expect(messages(partly)).toContain("Crew/Mira.md was changed since");
    const { "Crew/Captain.md": captain, ...rest } = before;
    expect(captain).toBeDefined();
    expect(await listing()).toEqual({ ...rest, "Crew/Mira.md": "theirs\n" });
  });
});

test("a full disk half way: the rest is not started, and everything can be put back", async () => {
  const before = await listing();
  beforeRewrite(3, () => Promise.reject(Object.assign(new Error("full"), { code: "ENOSPC" })));
  const stopped = await rename();
  expect(stopped).toMatchObject({ state: "needs-recovery", message: expect.stringMatching(/could not be written. The rest was not started/) });
  vi.mocked(fs.rename).mockRestore();
  expect(await recover(stopped, "restore")).toMatchObject({ state: "restored", problems: [] });
  expect(await listing()).toEqual(before);
});

describe("a server killed in the middle", { timeout: 60_000 }, () => {
  async function killedAt(pauseAt: string, env: Record<string, string> = { SOURCE: "Crew", DESTINATION: "Maps/Team" }): Promise<void> {
    const child = fork(childFile, { cwd: serverFolder, execArgv: ["--import", "tsx"], env: { ...process.env, PAUSE_AT: pauseAt, ...env } });
    const [message] = await Promise.race([once(child, "message"), once(child, "exit")]);
    expect(message).toBe("paused");
    child.kill("SIGKILL");
    expect(await once(child, "exit")).toEqual([null, "SIGKILL"]);
  }

  test("before the first file: nothing was moved, and the new folders are gone again", async () => {
    const before = await listing();
    await killedAt("first move");
    expect(await settled()).toMatchObject({ state: "failed", problems: [] });
    expect(await listing()).toEqual(before);
  });

  test.each(["app rename 1", "app rename 3", "app half 1", "app rewrite 1", "app half 4", "app rewrite 4"])(
    "at the step “%s”: all of it can be put back, and nothing is left behind, hidden files included",
    async step => {
      const before = await listing();
      await killedAt(step);
      const stopped = (await settled())!;
      expect(stopped.state).toBe("needs-recovery");
      expect(await recover(stopped, "restore")).toMatchObject({ state: "restored", problems: [] });
      expect(await listing()).toEqual(before);
    },
  );

  test.each(["app folder 1", "app folder 2"])("at the step “%s”, with every text written: the disk says that it worked", async step => {
    await killedAt(step);
    expect(await settled()).toMatchObject({ state: "verified", problems: [] });
    expect(await readdir(vault)).not.toContain("Crew");
    expect((await readdir(vault, { recursive: true })).filter(name => name.endsWith(".tmp"))).toEqual([]);
  });

  test("again during Put back, with a text half written: the next Put back finishes it", async () => {
    const before = await listing();
    await killedAt("app rewrite 4");
    const stopped = (await settled())!;
    await killedAt("app half 2", { RESTORE: stopped.id });
    expect(await recover(stopped, "restore")).toMatchObject({ state: "restored", problems: [] });
    expect(await listing()).toEqual(before);
  });

  test("again while Put back writes a picture that was gone: no half of it is left", async () => {
    const before = await listing();
    await killedAt("app rename 3");
    const picture = "face é.png";
    for (const folder of ["Crew", "Maps/Team"]) await rm(at(`${folder}/${picture}`), { force: true });
    const stopped = (await settled())!;
    expect(stopped.state).toBe("needs-recovery");
    await killedAt("app half 1", { RESTORE: stopped.id });
    expect((await readdir(at("Crew"))).filter(name => name.endsWith(".tmp"))).toEqual([expect.stringContaining(picture)]);
    expect(await recover(stopped, "restore")).toMatchObject({ state: "restored", problems: [] });
    expect(await listing()).toEqual(before);
  });

  test("the operation keeps to the app when the setting changed before the restart", async () => {
    const before = await listing();
    await killedAt("app rewrite 4");
    const obsidian = await installFakeObsidian(path.join(base, "obsidian"), vault);
    for (const [name, value] of Object.entries({ ...obsidian.env, NOTES_MOVE_WITH: "" })) vi.stubEnv(name, value);
    const edited = `${await read("Forms.md")}mine\n`;
    await put("Forms.md", edited);
    const stopped = (await settled())!;
    const partly = await recover(stopped, "restore");
    expect(messages(partly).split("\n")).toEqual([expect.stringContaining("Forms.md holds changes that may be yours")]);
    const { ".obsidian": folder, ".obsidian/app.json": settings, ...now } = await listing();
    expect([folder, settings]).not.toContain(undefined);
    expect(now).toEqual({ ...before, "Forms.md": edited });
    expect(await obsidian.moves()).toEqual([]);
  });

  test("an edit made while no server ran is told from a text the app wrote", async () => {
    await killedAt("app rewrite 6");
    // Links only, as the app would change them, yet not by it.
    const edited = (await read("Forms.md")).replace("[[Captains]]", "[[Ship]]");
    await put("Forms.md", edited);
    const stopped = (await settled())!;
    expect(stopped.state).toBe("needs-recovery");
    await recover(stopped, "restore");
    expect(await read("Forms.md")).toBe(edited);
  });

  test("Check again finds a move that was finished by hand, and Keep lists the links that stay broken", async () => {
    await killedAt("app rewrite 1", { SOURCE: "Crew/Captain.md", DESTINATION: "Crew/Mira.md" });
    const stopped = (await settled())!;
    expect(await recover(stopped, "check")).toMatchObject({ state: "needs-recovery" });
    for (const [rel, content] of Object.entries(corpusWithMira)) if (rel !== "Table.md") await put(rel, content);
    expect(messages(await recover(stopped, "check"))).toContain("lead where they did before");
    expect(await recover(stopped, "keep")).toMatchObject({ state: "accepted", problems: [{ links: expect.arrayContaining([expect.objectContaining({ path: "Table.md" })]) }] });
  });
});
