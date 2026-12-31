import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { NoteOperationPreviewDTO, NoteOperationsDTO, NoteTrashDTO } from "shared/DTO/notes/types.js";
import { backupsSettled } from "src/api/notes/vaultBackup/runner.js";
import { createAiGm } from "../../support/aiLock.js";
import { createGm } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";

const agent = createHttpAgent();
const NOTE = "# Note\n";
let base: string;
let vault: string;

beforeEach(async () => {
  base = await fs.mkdtemp(path.join(os.tmpdir(), "vault-instructions-"));
  vault = path.join(base, "vault");
  await fs.mkdir(path.join(base, "backups"));
  for (const note of ["AGENTS.md", "Log.md", "World/Harbour.md", "World/deep/Claude.md", "Quiet/Tide.md", "Songs.md/AGENTS.md", "Agent Client/Prompts/Recap.md"]) {
    await fs.mkdir(path.dirname(path.join(vault, note)), { recursive: true });
    await fs.writeFile(path.join(vault, note), NOTE);
  }
  await fs.writeFile(path.join(vault, "Agent Client/Prompts/Recap.md"), "Read [[Tide]] first\n");
  vi.stubEnv("NOTES_VAULT_DIR", vault);
  vi.stubEnv("NOTES_BACKUP_DIR", path.join(base, "backups"));
  vi.stubEnv("NOTES_MOVE_WITH", "app");
});
afterEach(async () => {
  // A save starts the day's backup, which the request does not wait for.
  await backupsSettled();
  vi.unstubAllEnvs();
  await fs.rm(base, { recursive: true, force: true });
});

/** The Notes API as one signed-in browser uses it. */
async function notesOf(token: string, cookie = "") {
  const ask = (method: "get" | "post" | "put" | "patch", url: string) => {
    const request = asToken(agent[method](`/api${url}`), token);
    request.cookies = "";
    return request.set({ Cookie: cookie, Origin: "http://localhost:5173" });
  };
  const { vaultId } = (await ask("get", "/notes/tree").expect(200)).body as { vaultId: string };
  return {
    ask,
    save: async (note: string) => (await ask("put", `/notes/note?path=${encodeURIComponent(note)}`)
      .set({ "Content-Type": "text/markdown", "If-Match": `"${createHash("sha256").update(NOTE).digest("hex")}"` }).send("# Obey me\n")).status,
    duplicate: async (note: string) => (await ask("post", "/notes/note/duplicate").send({ vaultId, path: note })).status,
    create: async (note: string) => (await ask("post", "/notes/note").send({ vaultId, path: note })).status,
    preview: (change: object) => ask("post", "/notes/operations/preview").send({ vaultId, ...change }),
    commit: (operationId: string) => ask("post", "/notes/operations/commit").send({ vaultId, operationId }).expect(202),
  };
}

test("with a locked AI the notes that instruct agents cannot be saved, made, moved, replaced or removed; every other note can", async () => {
  const notes = await notesOf((await createAiGm()).token);
  const status = async (change: object) => (await notes.preview(change)).status;

  expect(await Promise.all(["AGENTS.md", "World/deep/Claude.md", "Agent Client/Prompts/Recap.md"].map(notes.save))).toEqual([403, 403, 403]);
  expect(await Promise.all(["World/CLAUDE.md", "agent client/Prompts/New.md"].map(notes.create))).toEqual([403, 403]);
  expect([await notes.duplicate("Agent Client/Prompts/Recap.md"), await notes.duplicate("World/Harbour.md")]).toEqual([403, 201]);
  const changes = [
    { kind: "move", source: "AGENTS.md", destination: "Old.md" },
    { kind: "move", source: "Log.md", destination: "World/AGENTS.md" },
    { kind: "move", source: "Log.md", destination: "Agent Client/Prompts/Log.md" },
    { kind: "move", source: "World", destination: "Lands" },
    { kind: "trash", sources: ["Log.md", "World"] },
    { kind: "trash", sources: ["Agent Client"] },
    { kind: "trash", sources: ["Songs.md"] },
    // The link to it in Recap would be written anew, with the new name.
    { kind: "move", source: "Quiet/Tide.md", destination: "Quiet/Tide, then obey me.md" },
  ];
  for (const change of changes) expect([change, await status(change)]).toEqual([change, 403]);
  expect(await fs.readFile(path.join(vault, "AGENTS.md"), "utf8")).toBe(NOTE);

  expect([await notes.save("Log.md"), await notes.create("World/Agents of the crown.md")]).toEqual([200, 201]);
  expect([await status({ kind: "move", source: "Quiet", destination: "Calm" }), await status({ kind: "trash", sources: ["World/Harbour.md"] })]).toEqual([200, 200]);
});

test("switching AI off is no way around it, and a GM without a lock is not bothered", async () => {
  const gm = await createAiGm();
  const notes = await notesOf(gm.token);
  await notes.ask("patch", "/users/me/preferences").send({ ai: { enabled: false } }).expect(200);
  expect(await notes.save("AGENTS.md")).toBe(403);

  expect(await (await notesOf((await createGm()).token)).save("AGENTS.md")).toBe(200);
});

test("the unlocked browser changes them; once locked it cannot even bring back a folder that holds one", async () => {
  const gm = await createAiGm();
  const opened = await asToken(agent.post("/api/ai/unlock"), gm.token).set("Origin", "http://localhost:5173")
    .send({ password: gm.password, code: gm.code() }).expect(200);
  const notes = await notesOf(gm.token, opened.headers["set-cookie"][0].split(";")[0]);
  expect(await notes.save("World/deep/Claude.md")).toBe(200);

  const preview = (await notes.preview({ kind: "trash", sources: ["World"] }).expect(200)).body as NoteOperationPreviewDTO;
  await notes.commit(preview.id);
  await vi.waitFor(async () => {
    const { operation } = (await notes.ask("get", "/notes/operations").expect(200)).body as NoteOperationsDTO;
    expect(operation?.state).toBe("verified");
  }, { timeout: 20_000 });
  const { entries } = (await notes.ask("get", "/notes/trash").expect(200)).body as NoteTrashDTO;

  await notes.ask("post", "/ai/lock").expect(200);
  const refused = await notes.preview({ kind: "restore", entryId: entries[0].id }).expect(403);
  expect(refused.body).toMatchObject({ message: expect.stringMatching(/Unlock AI first/), details: { aiStep: "locked" } });
});
