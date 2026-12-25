import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import notesService from "./notesService.js";
import { lookAtNotes, setMemoryListener, type NoteText } from "./vaultMemory.js";

let folder: string;
let vault: string;
/** What was told, in order: path, old text, new text. */
let told: [string, string | null, string | null][];
let isListening: boolean;

const shown = (text: NoteText | null) => text && (text.bytes?.toString("utf8") ?? "(not kept)");
const at = (rel: string) => path.join(vault, ...rel.split("/"));
/** As an agent does it: without telling. */
const put = async (rel: string, content: string | Buffer) => {
  await fs.mkdir(path.dirname(at(rel)), { recursive: true });
  await fs.writeFile(at(rel), content);
};
const read = async (rel: string) => notesService.getNote(rel);
const look = async () => {
  told = [];
  await lookAtNotes();
  return told;
};

beforeEach(async () => {
  folder = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "memory-")));
  vault = path.join(folder, "vault");
  vi.stubEnv("NOTES_VAULT_DIR", vault);
  await put("Crew/Captain.md", "# Captain\n");
  await put("Crew/Cook.md", "# Cook\n");
  told = [];
  isListening = true;
  setMemoryListener({ isListening: () => isListening, differs: ({ path: file, before, after }) => { told.push([file, shown(before), shown(after)]); return true; }, wrote: () => {} });
  await lookAtNotes();
});

afterEach(async () => {
  setMemoryListener({ isListening: () => false, differs: () => false, wrote: () => {} });
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await fs.rm(folder, { recursive: true, force: true });
});

describe("what somebody else wrote", () => {
  test("is told once with the old text: changed, new and deleted notes, also in a new folder", async () => {
    await put("Crew/Captain.md", "# Captain\nA secret.\n");
    await put("Docks/Pier.md", "# Pier\n");
    await put("Docks/map.png", "x");
    await fs.rm(at("Crew/Cook.md"));
    expect(await look()).toEqual([
      ["Crew/Cook.md", "# Cook\n", null],
      ["Crew/Captain.md", "# Captain\n", "# Captain\nA secret.\n"],
      ["Docks/Pier.md", null, "# Pier\n"],
    ]);
    expect(await look()).toEqual([]);
  });

  test("is found although the size and the time are as before, and a note only touched is none", async () => {
    const { atime, mtime } = await fs.stat(at("Crew/Cook.md"));
    await put("Crew/Cook.md", "# Kook\n");
    await fs.utimes(at("Crew/Cook.md"), atime, mtime);
    await fs.utimes(at("Crew/Captain.md"), new Date(), new Date());
    expect(await look()).toEqual([["Crew/Cook.md", "# Cook\n", "# Kook\n"]]);
  });

  test("is told without its text when that is too large or no text", async () => {
    await put("Crew/Cook.md", Buffer.from([0xff, 0xfe, 0x41]));
    await put("Crew/Captain.md", "x".repeat(1_100_000));
    expect(await look()).toEqual([["Crew/Captain.md", "# Captain\n", "(not kept)"], ["Crew/Cook.md", "# Cook\n", "(not kept)"]]);
  });

  test("tells a note that only got another spelling of its name as one that went and one that came", async () => {
    await fs.rename(at("Crew/Cook.md"), at("Crew/cook.md"));
    expect(await look()).toEqual([["Crew/Cook.md", "# Cook\n", null], ["Crew/cook.md", null, "# Cook\n"]]);
  });
});

describe("what the app wrote", () => {
  test("is not told: a save, a new note and its first text, a duplicate, a note written anew", async () => {
    const { vaultId } = await notesService.getTree();
    const { hash } = await read("Crew/Captain.md");
    await notesService.saveNote("Crew/Captain.md", "# Captain Vex\n", hash);
    const made = await notesService.createNote("Crew/Bosun.md", vaultId!);
    await notesService.saveNote("Crew/Bosun.md", "# Bosun\n", made.hash, "autosave");
    await notesService.duplicateNote("Crew/Captain.md", vaultId!);
    expect(told).toEqual([]);
    expect(await look()).toEqual([]);
    await fs.rm(at("Crew/Cook.md"));
    await look();
    await notesService.rewriteNote("Crew/Cook.md", Buffer.from("# Cook\n"), vaultId!);
    expect(await look()).toEqual([]);
  });

  test("tells first what it replaces when that was not known, and then only its own text is", async () => {
    await put("Crew/Captain.md", "# Captain\nBy the agent.\n");
    const { hash } = await read("Crew/Captain.md");
    await notesService.saveNote("Crew/Captain.md", "# Captain\nBy the agent.\nBy the GM.\n", hash);
    expect(told).toEqual([["Crew/Captain.md", "# Captain\n", "# Captain\nBy the agent.\n"]]);
    await put("Crew/Captain.md", "# Captain\nBy the GM.\nAnd again.\n");
    expect(await look()).toEqual([["Crew/Captain.md", "# Captain\nBy the agent.\nBy the GM.\n", "# Captain\nBy the GM.\nAnd again.\n"]]);
  });

  test("through a linked note counts for the file it leads to", async () => {
    await fs.symlink(at("Crew/Captain.md"), at("Boss.md"));
    await look();
    const { hash } = await read("Boss.md");
    await notesService.saveNote("Boss.md", "# Boss\n", hash);
    expect(await look()).toEqual([]);
    await put("Boss.md", "# By the agent\n");
    expect(await look()).toEqual([["Crew/Captain.md", "# Boss\n", "# By the agent\n"]]);
  });
});

describe("a vault that cannot be read", () => {
  test("fails the look and takes no note for deleted, whether its folder went or an empty one is in its place", async () => {
    await fs.rename(vault, `${vault}-away`);
    await expect(lookAtNotes()).rejects.toMatchObject({ statusCode: 503 });
    await fs.mkdir(vault);
    await expect(lookAtNotes()).rejects.toMatchObject({ statusCode: 503 });
    expect(told).toEqual([]);
    await fs.rmdir(vault);
    await fs.rename(`${vault}-away`, vault);
    expect(await look()).toEqual([]);
  });

  test("that is another folder at the same place is learned anew once nobody listens, and nothing of it is told", async () => {
    await fs.rename(vault, `${vault}-away`);
    await put("Crew/Captain.md", "# Captain of the new drive\n");
    await expect(lookAtNotes()).rejects.toMatchObject({ statusCode: 503 });
    isListening = false;
    expect(await look()).toEqual([]);
    isListening = true;
    await put("Crew/Captain.md", "# By the agent\n");
    expect(await look()).toEqual([["Crew/Captain.md", "# Captain of the new drive\n", "# By the agent\n"]]);
  });

  test("names a note that is there and cannot be opened, also when it was never read, until it can", async () => {
    await put("Crew/Cook.md", "# Locked\n");
    await put("Crew/Mate.md", "# Mate\n");
    for (const note of ["Crew/Cook.md", "Crew/Mate.md"]) await fs.chmod(at(note), 0o000);
    expect((await lookAtNotes()).sort()).toEqual(["Crew/Cook.md", "Crew/Mate.md"]);
    // The first look at a vault, with the same notes in it.
    isListening = false;
    await fs.rename(vault, `${vault}-old`);
    await fs.cp(`${vault}-old`, vault, { recursive: true, filter: file => !file.endsWith("Cook.md") && !file.endsWith("Mate.md") });
    await put("Crew/Mate.md", "# Mate\n");
    const open = vi.spyOn(fs, "readFile").mockRejectedValue(Object.assign(new Error("locked"), { code: "EBUSY" }));
    expect((await lookAtNotes()).sort()).toEqual(["Crew/Captain.md", "Crew/Mate.md"]);
    // The lock goes and nothing about the files has changed.
    open.mockRestore();
    expect(await lookAtNotes()).toEqual([]);
    isListening = true;
    await put("Crew/Mate.md", "# By the agent\n");
    expect(await look()).toEqual([["Crew/Mate.md", "# Mate\n", "# By the agent\n"]]);
  });

  test("names a folder it could not look into, and takes nothing in it for deleted", async () => {
    await fs.chmod(at("Crew"), 0o000);
    try {
      expect(await lookAtNotes()).toEqual(["Crew"]);
    } finally {
      await fs.chmod(at("Crew"), 0o755);
    }
    expect(told).toEqual([]);
  });
});

describe("a deleted note that is written anew", () => {
  test("gets its exact bytes and its folders back", async () => {
    const { vaultId } = await notesService.getTree();
    const bytes = Buffer.from("\uFEFF# Cook\r\nNo end of line", "utf8");
    await fs.rm(at("Crew"), { recursive: true });
    await notesService.rewriteNote("Crew/Galley/Cook.md", bytes, vaultId!);
    expect(await fs.readFile(at("Crew/Galley/Cook.md"))).toEqual(bytes);
    expect(await fs.readdir(at("Crew/Galley"))).toEqual(["Cook.md"]);
  });

  test("never takes a name that is there in any spelling, nor a place outside the vault", async () => {
    const { vaultId } = await notesService.getTree();
    await fs.mkdir(path.join(folder, "outside"));
    await fs.symlink(path.join(folder, "outside"), at("Linked"));
    for (const taken of ["Crew/Cook.md", "Crew/COOK.md", "crew/Mate.md", "Linked/New.md"]) {
      await expect(notesService.rewriteNote(taken, Buffer.from("mine"), vaultId!)).rejects.toMatchObject({ statusCode: 409 });
    }
    expect((await read("Crew/Cook.md")).content).toBe("# Cook\n");
    expect(await fs.readdir(path.join(folder, "outside"))).toEqual([]);
  });
});
