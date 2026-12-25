import fs, { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { hashContent } from "../vaultStore.js";
import { removeLeftovers, renameWithoutReplacing } from "./putBack.js";

let folder: string;
const at = (name: string) => path.join(folder, name);

beforeEach(async () => {
  folder = await mkdtemp(path.join(os.tmpdir(), "vault-put-back-"));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(folder, { recursive: true, force: true });
});

test("a rename that meets two edits, one of them in no backup, leaves both files", async () => {
  await writeFile(at("old.md"), "backed up");
  const realLink = fs.link.bind(fs);
  vi.spyOn(fs, "link").mockImplementation(async (from, to) => {
    await writeFile(from, "first edit");
    await realLink(from, to);
    await writeFile(at("saved"), "second edit");
    await fs.rename(at("saved"), from);
  });
  expect(await renameWithoutReplacing(at("old.md"), at("new.md"), hashContent(Buffer.from("backed up")))).toBe("replaced");
  expect([await readFile(at("old.md"), "utf8"), await readFile(at("new.md"), "utf8")]).toEqual(["second edit", "first edit"]);
});

test("a file replaced right before it is linked moves as a whole", async () => {
  await writeFile(at("old.md"), "backed up");
  const realLink = fs.link.bind(fs);
  vi.spyOn(fs, "link").mockImplementation(async (from, to) => {
    await writeFile(at("saved"), "edit");
    await fs.rename(at("saved"), from);
    await realLink(from, to);
  });
  expect(await renameWithoutReplacing(at("old.md"), at("new.md"), hashContent(Buffer.from("backed up")))).toBe("done");
  expect(await readdir(folder)).toEqual(["new.md"]);
  expect(await readFile(at("new.md"), "utf8")).toBe("edit");
});

test("looking for half written files opens no hidden file that belongs to another name", async () => {
  await writeFile(at(".Note.md.0123abcd.tmp"), "ha");
  await writeFile(at(".Other.md.0123abcd.tmp"), "ha");
  await mkdir(at(".Folder.0123abcd.tmp"));
  const opened = vi.spyOn(fs, "readFile");
  await removeLeftovers([{ abs: at("Note.md"), contents: () => Promise.resolve([Buffer.from("half")]) }]);
  expect(opened.mock.calls.map(([file]) => file)).toEqual([at(".Note.md.0123abcd.tmp")]);
  expect((await readdir(folder)).sort()).toEqual([".Folder.0123abcd.tmp", ".Other.md.0123abcd.tmp"]);
});
