import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { listReferences } from "./referenceIndex.js";

const canDenyReads = typeof process.getuid === "function" && process.getuid() !== 0;

let vault: string;
let savedVaultDir: string | undefined;

async function put(rel: string, content: string) {
  const abs = path.join(vault, ...rel.split("/"));
  await mkdir(path.dirname(abs), { recursive: true });
  await writeFile(abs, content);
}

beforeEach(async () => {
  savedVaultDir = process.env.NOTES_VAULT_DIR;
  vault = await mkdtemp(path.join(os.tmpdir(), "refs-"));
  process.env.NOTES_VAULT_DIR = vault;
});

afterEach(async () => {
  if (savedVaultDir === undefined) delete process.env.NOTES_VAULT_DIR;
  else process.env.NOTES_VAULT_DIR = savedVaultDir;
  await rm(vault, { recursive: true, force: true });
});

test("Notes past the limit and folders that cannot be listed are counted, and the answer says it is incomplete.", async () => {
  await put("a.md", "[[b]]\n");
  await put("b.md", "");
  await put("locked/c.md", "[[a]]\n");

  await expect(listReferences()).resolves.toMatchObject({ complete: true, omittedNotes: 0 });
  // The note the limit left out is reported missing, which is why the counts matter.
  await expect(listReferences(1)).resolves.toMatchObject({
    complete: false,
    omittedNotes: 2,
    references: [{ path: "a.md", status: "missing" }],
  });

  if (!canDenyReads) return;
  const locked = path.join(vault, "locked");
  await chmod(locked, 0o000);
  try {
    await expect(listReferences()).resolves.toMatchObject({
      complete: false,
      unlistedFolders: 1,
      references: [{ path: "a.md", status: "resolved" }],
    });
  } finally {
    await chmod(locked, 0o755);
  }
});

test("A missing block is told apart from one that exists, also for a link within its own note.", async () => {
  await put("a.md", "[[#^here]] [[#^gone]] [x](b.md#Two%20words)\n\nline ^here\n");
  await put("b.md", "## Two words\n");

  const { references } = await listReferences();

  expect(references.map(({ fragment, status }) => [fragment, status])).toEqual([
    ["^here", "resolved"],
    ["^gone", "missing-anchor"],
    ["Two words", "resolved"],
  ]);
});

test("A link to a PDF is resolved, missing or ambiguous like a link to a note.", async () => {
  await put("Rules/Core.pdf", "%PDF-");
  await put("A/Map.pdf", "%PDF-");
  await put("B/Map.pdf", "%PDF-");
  await put("a.md", "[[Core.pdf#page=12|rules]] [[Gone.pdf]] [[Map.pdf]] [x](Rules/Core.pdf#page=3)\n");

  const { references } = await listReferences();

  expect(references.map(({ kind, status }) => [kind, status])).toEqual([
    ["pdf", "resolved"],
    ["pdf", "missing"],
    ["pdf", "ambiguous"],
    ["pdf", "resolved"],
  ]);
});
