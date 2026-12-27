import fs, { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import notesService from "./notesService.js";
import { changeStructure, holdStructure } from "./vaultQueue.js";

let vault: string;
let vaultId: string;

async function put(rel: string, content: string | Buffer): Promise<void> {
  const abs = path.join(vault, ...rel.split("/"));
  await mkdir(path.dirname(abs), { recursive: true });
  await writeFile(abs, content);
}

const listing = async () => (await readdir(vault, { recursive: true })).sort();

beforeEach(async () => {
  vault = await fs.realpath(await mkdtemp(path.join(os.tmpdir(), "vault-")));
  vi.stubEnv("NOTES_VAULT_DIR", vault);
  await put("Crew/Captain.md", "# Captain\n");
  vaultId = (await notesService.getTree()).vaultId!;
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await rm(vault, { recursive: true, force: true });
});

describe("a new folder", () => {
  test("is made in an existing folder and listed while it is empty", async () => {
    expect(await notesService.createFolder("Crew/Deck hands", vaultId)).toEqual({ path: "Crew/Deck hands" });
    expect((await notesService.getTree()).folders).toEqual(["Crew", "Crew/Deck hands"]);
  });

  test("is refused when the name is taken, also in another case or by a file", async () => {
    await put("Map.png", "x");
    const before = await listing();
    for (const taken of ["Crew", "crew", "Crew/captain.MD", "map.PNG"]) {
      await expect(notesService.createFolder(taken, vaultId)).rejects.toMatchObject({ statusCode: 409, body: { code: "exists" } });
    }
    expect(await listing()).toEqual(before);
  });

  test("is refused in a missing or linked folder, in another vault, and with a name Windows or a link cannot hold", async () => {
    await fs.symlink(path.join(vault, "Crew"), path.join(vault, "Linked"));
    const before = await listing();
    await expect(notesService.createFolder("Nowhere/New", vaultId)).rejects.toMatchObject({ statusCode: 404 });
    await expect(notesService.createFolder("Linked/New", vaultId)).rejects.toMatchObject({ statusCode: 404 });
    await expect(notesService.createFolder("New", "0".repeat(64))).rejects.toMatchObject({ statusCode: 412 });
    for (const name of [".hidden", "../out", "a:b", "what?", "CON", "nul.old", "tail.", "tail ", "one#two", "a [b]", "a%%b", ""]) {
      await expect(notesService.createFolder(name, vaultId)).rejects.toMatchObject({ statusCode: 400 });
    }
    expect(await listing()).toEqual(before);
  });
});

describe("a duplicated note", () => {
  test("has the same bytes beside the original, under the next free name", async () => {
    const bytes = Buffer.from([0xef, 0xbb, 0xbf, 0x23, 0x0d, 0x0a, 0xff, 0x00]);
    await put("Crew/Odd.md", bytes);
    expect(await notesService.duplicateNote("Crew/Odd.md", vaultId)).toEqual({ path: "Crew/Odd copy.md" });
    await put("Crew/odd COPY 2.md", "taken");
    expect(await notesService.duplicateNote("Crew/Odd.md", vaultId)).toEqual({ path: "Crew/Odd copy 3.md" });
    expect(await readFile(path.join(vault, "Crew/Odd copy 3.md"))).toEqual(bytes);
    expect((await listing()).filter(name => name.includes(".tmp"))).toEqual([]);
  });

  test("never takes a name that a link already uses, for another note or for none", async () => {
    await put("Ship/Captain copy.md", "another one");
    await put("Log.md", "[[Captain copy]] and [[Captain copy 2]] and [x](Crew/Captain%20copy%203.md)");
    expect(await notesService.duplicateNote("Crew/Captain.md", vaultId)).toEqual({ path: "Crew/Captain copy 4.md" });
  });

  test("passes over names that links in properties and comments look for, and leaves every note as it is", async () => {
    const captain = "---\nmentor: \"[[Captain copy]]\"\n---\n# Captain\n%% [[captain COPY 2|him]] %%\n";
    await put("Crew/Captain.md", captain);
    const npc = [
      "---",
      "rival: '[[CAPTAIN copy 3#Past|the captain]]'",
      "allies:",
      "  - \"[[Crew/Captain copy 4]]\"",
      "  - \"[him](<Crew/captain copy 5.md>)\"",
      "known: seen with [[Captain copy 6]] at sea",
      "bare: [[Captain copy 7]]",
      "---",
      "%%",
      "Later: [x](Captain%20Copy%208.md)",
      "%%",
      "[[ Captain copy 9 ]] and [x](<Captain copy 10.md>)",
      "",
    ].join("\r\n");
    await put("People/Npc.md", npc);

    expect(await notesService.duplicateNote("Crew/Captain.md", vaultId)).toEqual({ path: "Crew/Captain copy 11.md" });
    expect(await notesService.duplicateNote("Crew/Captain.md", vaultId)).toEqual({ path: "Crew/Captain copy 12.md" });
    for (const note of ["Captain.md", "Captain copy 11.md", "Captain copy 12.md"]) {
      expect(await readFile(path.join(vault, "Crew", note), "utf8")).toBe(captain);
    }
    expect(await readFile(path.join(vault, "People/Npc.md"), "utf8")).toBe(npc);
  });

  test("goes to the next name when another program takes the chosen one at the last moment", async () => {
    await put("Npc.md", "---\nrival: \"[[Captain copy]]\"\n---\n");
    const link = fs.link;
    vi.spyOn(fs, "link").mockImplementationOnce(async (from, to) => {
      expect(path.basename(String(to))).toBe("Captain copy 2.md");
      await writeFile(to as string, "from Obsidian");
      await link(from, to);
    });
    expect(await notesService.duplicateNote("Crew/Captain.md", vaultId)).toEqual({ path: "Crew/Captain copy 3.md" });
    expect(await readFile(path.join(vault, "Crew/Captain copy 2.md"), "utf8")).toBe("from Obsidian");
    expect(await readFile(path.join(vault, "Crew/Captain copy 3.md"), "utf8")).toBe("# Captain\n");
    expect((await listing()).filter(name => name.includes(".tmp"))).toEqual([]);
  });

  test("is refused for a missing note and for another vault", async () => {
    await expect(notesService.duplicateNote("Crew/Nobody.md", vaultId)).rejects.toMatchObject({ statusCode: 404 });
    await expect(notesService.duplicateNote("Crew/Captain.md", "0".repeat(64))).rejects.toMatchObject({ statusCode: 412 });
  });
});

test("while the structure changes every other write is refused at once, and the change waits for writes already accepted", async () => {
  const note = await notesService.getNote("Crew/Captain.md");
  const save = notesService.saveNote("Crew/Captain.md", "# Changed\n", note.hash);
  let found = "";
  let finish = () => {};
  const change = changeStructure(async () => {
    found = await readFile(path.join(vault, "Crew/Captain.md"), "utf8");
    await new Promise<void>(resolve => { finish = resolve; });
  });
  const saved = await save;
  await vi.waitFor(() => expect(found).toBe("# Changed\n"));

  const busy = { statusCode: 409, body: { code: "vault-busy" } };
  await expect(notesService.saveNote("Crew/Captain.md", "# Lost\n", saved.hash)).rejects.toMatchObject(busy);
  await expect(notesService.createNote("New.md", vaultId)).rejects.toMatchObject(busy);
  await expect(notesService.createFolder("New", vaultId)).rejects.toMatchObject(busy);
  await expect(notesService.duplicateNote("Crew/Captain.md", vaultId)).rejects.toMatchObject(busy);
  await expect(notesService.takeBackup(vaultId)).rejects.toMatchObject(busy);
  await expect(changeStructure(async () => {})).rejects.toMatchObject(busy);
  finish();
  await change;

  expect((await notesService.saveNote("Crew/Captain.md", "# Again\n", saved.hash)).content).toBe("# Again\n");
  expect(await listing()).toEqual(["Crew", "Crew/Captain.md"]);
});

test("while an AI agent works here the structure stays and saving goes on, and no agent begins while it changes", async () => {
  const [release, other] = [holdStructure(), holdStructure()];
  await expect(changeStructure(async () => {})).rejects.toMatchObject({ statusCode: 409, message: expect.stringContaining("Stop the answer first") });
  const note = await notesService.getNote("Crew/Captain.md");
  expect((await notesService.saveNote("Crew/Captain.md", "# Changed\n", note.hash)).content).toBe("# Changed\n");
  // Two answers hold it, and one of them ending twice does not end the other's hold.
  release();
  release();
  await expect(changeStructure(async () => {})).rejects.toMatchObject({ statusCode: 409 });
  other();
  await changeStructure(async () => {
    expect(holdStructure).toThrow("being reorganised");
  });
  holdStructure()();
});
