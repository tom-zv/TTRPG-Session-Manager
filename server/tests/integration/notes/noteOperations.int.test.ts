import { once } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { NoteDTO, NoteImagesDTO, NoteOperationDTO, NoteOperationPreviewDTO, NoteOperationsDTO, NoteTrashDTO, NoteVersionsDTO } from "shared/DTO/notes/types.js";
import { corpusWithMira, linkCorpus } from "../../fixtures/noteLinkCorpus.js";
import { forkAiServer } from "../../support/aiServer.js";
import { createGm, createPlayer } from "../../support/factories.js";
import { installFakeObsidian, type FakeObsidian } from "../../support/fakeObsidian.js";
import { asToken, createHttpAgent } from "../../support/http.js";

const agent = createHttpAgent();
let base: string;
let vault: string;
let token: string;
let obsidian: FakeObsidian;
/** Every answer of a test, to look for server paths in. */
let answers: string[];

async function get(): Promise<NoteOperationsDTO> {
  const { body } = await asToken(agent.get("/api/notes/operations"), token).expect(200);
  answers.push(JSON.stringify(body));
  return body as NoteOperationsDTO;
}

async function post<T = { message: string; code?: string }>(url: string, body: object, status: number): Promise<T> {
  const response = await asToken(agent.post("/api/notes" + url), token).send(body).expect(status);
  answers.push(JSON.stringify(response.body));
  return response.body as T;
}

const settled = () => vi.waitFor(async () => {
  const { operation } = await get();
  expect(operation?.state).not.toBe("running");
  return operation;
}, { timeout: 30_000 });

beforeEach(async () => {
  base = await fs.mkdtemp(path.join(os.tmpdir(), "vault-operations-"));
  vault = path.join(base, "vault");
  await fs.mkdir(path.join(vault, "Crew"), { recursive: true });
  await fs.mkdir(path.join(base, "location"));
  await fs.writeFile(path.join(vault, "Crew/Captain.md"), "# Captain\n");
  await fs.writeFile(path.join(vault, "Log.md"), "[[Captain]]\n");
  obsidian = await installFakeObsidian(path.join(base, "obsidian"), vault);
  vi.stubEnv("NOTES_VAULT_DIR", vault);
  vi.stubEnv("NOTES_BACKUP_DIR", path.join(base, "location"));
  for (const [name, value] of Object.entries(obsidian.env)) vi.stubEnv(name, value);
  token = (await createGm()).token;
  answers = [];
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await fs.rm(base, { recursive: true, force: true });
});

test("a GM looks at a rename, carries it out and puts a stopped one back, and no answer holds a server path", async () => {
  const { vaultId, setupProblems, operation } = await get();
  expect([setupProblems, operation]).toEqual([[], null]);
  expect(await post("/operations/connection", { vaultId }, 200)).toEqual({ problem: null });

  const request = { vaultId, kind: "move", source: "Crew/Captain.md", destination: "Crew/Skipper.md" };
  const preview = await post<NoteOperationPreviewDTO>("/operations/preview", request, 200);
  expect(preview).toMatchObject({ blockers: [], updates: [{ path: "Log.md", line: 1 }], affected: ["Crew/Captain.md", "Log.md"] });
  const commit = { vaultId, operationId: preview.id };
  expect(await post<NoteOperationDTO>("/operations/commit", commit, 202)).toMatchObject({ id: preview.id, state: "running" });
  expect(await settled()).toMatchObject({ id: preview.id, state: "verified", linksChecked: 1 });
  expect(await post<NoteOperationDTO>("/operations/commit", commit, 202)).toMatchObject({ state: "verified" });
  expect(await fs.readFile(path.join(vault, "Log.md"), "utf8")).toBe("[[Skipper]]\n");

  await obsidian.behave({ trouble: { move: 2, what: "write", files: { "Log.md": "gone\n" } } });
  const again = await post<NoteOperationPreviewDTO>("/operations/preview", { ...request, source: "Crew", destination: "Team" }, 200);
  await post("/operations/commit", { vaultId, operationId: again.id }, 202);
  expect(await settled()).toMatchObject({ id: again.id, state: "needs-recovery" });
  const blocked = await post<NoteOperationPreviewDTO>("/operations/preview", request, 200);
  expect(await post("/operations/commit", { vaultId, operationId: blocked.id }, 409)).toMatchObject({ code: "blocked" });
  expect(await post<NoteOperationDTO>("/operations/recover", { vaultId, operationId: again.id, action: "restore" }, 200))
    .toMatchObject({ state: "restored" });
  expect(await fs.readFile(path.join(vault, "Log.md"), "utf8")).toBe("[[Skipper]]\n");
  await fs.rm(vault, { recursive: true });
  await post("/operations/preview", request, 503);
  expect(answers.join("\n")).not.toContain(base);
}, 60_000);

test("without Obsidian a GM trashes a folder and an image, sees both in the trash and restores one, and no answer holds a server path", async () => {
  vi.stubEnv("NOTES_OBSIDIAN_CLI", "");
  await fs.writeFile(path.join(vault, "map.png"), "png");
  const { vaultId, trashProblems } = await get();
  expect(trashProblems).toEqual([]);
  const read = async <T>(url: string): Promise<T> => {
    const { body } = await asToken(agent.get("/api/notes" + url), token).expect(200);
    answers.push(JSON.stringify(body));
    return body as T;
  };
  const carryOut = async (change: object) => {
    const preview = await post<NoteOperationPreviewDTO>("/operations/preview", { vaultId, ...change }, 200);
    expect(preview.blockers).toEqual([]);
    await post("/operations/commit", { vaultId, operationId: preview.id }, 202);
    return settled();
  };
  expect(await read<NoteImagesDTO>("/images")).toMatchObject({ vaultId, complete: true, images: [{ path: "map.png", size: 3, uses: [] }] });
  expect(await carryOut({ kind: "trash", sources: ["Crew", "map.png"] })).toMatchObject({ kind: "trash", state: "verified" });
  expect(await fs.readdir(vault)).toEqual([".obsidian", "Log.md"]);
  const { entries } = await read<NoteTrashDTO>("/trash");
  expect(entries.map(entry => entry.path).sort()).toEqual(["Crew", "map.png"]);
  const crew = entries.find(entry => entry.path === "Crew")!;
  expect(crew).toMatchObject({ kind: "folder", notes: 1, linkedFrom: 1 });
  expect(await carryOut({ kind: "restore", entryId: crew.id })).toMatchObject({ kind: "restore", state: "verified" });
  expect(await fs.readFile(path.join(vault, "Crew/Captain.md"), "utf8")).toBe("# Captain\n");
  expect(await read<NoteTrashDTO>("/trash")).toMatchObject({ entries: [{ path: "map.png" }] });
  for (const entryId of [crew.id, "../../x"]) await post("/operations/preview", { vaultId, kind: "restore", entryId }, 404);
  expect(await obsidian.moves()).toEqual([]);
  expect(answers.join("\n")).not.toContain(base);
}, 60_000);

test("with NOTES_MOVE_WITH=app and no Obsidian a GM renames a note, a picture and a folder, and every link and byte is right", async () => {
  vi.stubEnv("NOTES_MOVE_WITH", "app");
  vi.stubEnv("NOTES_OBSIDIAN_CLI", "");
  vi.stubEnv("NOTES_OBSIDIAN_VAULT", "");
  await fs.rm(vault, { recursive: true });
  const put = async (rel: string, content: string | Buffer) => {
    await fs.mkdir(path.dirname(path.join(vault, rel)), { recursive: true });
    await fs.writeFile(path.join(vault, rel), content);
  };
  for (const [rel, content] of Object.entries(linkCorpus)) await put(rel, content);
  await fs.mkdir(path.join(vault, "Crew/Empty"));
  const bytes = async () => {
    const found: Record<string, string> = {};
    for (const entry of await fs.readdir(vault, { recursive: true, withFileTypes: true })) {
      const abs = path.join(entry.parentPath, entry.name);
      if (entry.isFile()) found[path.relative(vault, abs)] = await fs.readFile(abs, "latin1");
    }
    return found;
  };
  const expected = (files: Record<string, string | Buffer>) =>
    Object.fromEntries(Object.entries(files).map(([rel, content]) => [rel, Buffer.from(content).toString("latin1")]));

  const { vaultId, mover, setupProblems } = await get();
  expect([mover, setupProblems]).toEqual(["app", []]);
  expect((await post<{ problem: string }>("/operations/connection", { vaultId }, 200)).problem).toContain("without Obsidian");
  const move = async (source: string, destination: string) => {
    const preview = await post<NoteOperationPreviewDTO>("/operations/preview", { vaultId, kind: "move", source, destination }, 200);
    expect(preview.blockers).toEqual([]);
    await post("/operations/commit", { vaultId, operationId: preview.id }, 202);
    expect(await settled()).toMatchObject({ id: preview.id, state: "verified", problems: [] });
    return preview;
  };
  // A saved version goes along with the note.
  const url = "/api/notes/note?path=" + encodeURIComponent("Crew/Captain.md");
  const { hash } = (await asToken(agent.get(url), token).expect(200)).body as NoteDTO;
  const save = async (text: string, known: string) => (await asToken(agent.put(url), token)
    .set("If-Match", known).set("Content-Type", "text/markdown").send(text).expect(200)).body as NoteDTO;
  await save(String(linkCorpus["Crew/Captain.md"]), (await save("draft\n", hash)).hash);

  await move("Crew/Captain.md", "Crew/Mira.md");
  expect(await bytes()).toEqual(expected(corpusWithMira));
  const versions = (await asToken(agent.get("/api/notes/versions?path=" + encodeURIComponent("Crew/Mira.md")), token).expect(200)).body as NoteVersionsDTO;
  expect(versions.versions).toHaveLength(2);

  await move("Crew/Mira.md", "Crew/mira.md");
  await move("Crew/mira.md", "Crew/Mira.md");
  await move("Maps/old map.png", "Maps/chart.png");
  expect(await fs.readFile(path.join(vault, "Board.canvas"), "utf8")).toContain('"background":"Maps/chart.png"');
  await move("Maps/chart.png", "Maps/old map.png");
  expect(await bytes()).toEqual(expected(corpusWithMira));
  await move("Crew", "Maps/Team");
  expect(await fs.readdir(path.join(vault, "Maps/Team"))).toEqual(["Cook.md", "Deep", "Empty", "Mira.md", "face é.png"]);
  expect(await fs.readFile(path.join(vault, "Bom.md"), "utf8")).toBe(corpusWithMira["Bom.md"]);
  await move("Maps/Team", "Crew");
  // The way out of the folder and back in went through its name, so it was written anew.
  const { "Crew/Cook.md": cook, ...rest } = await bytes();
  const { "Crew/Cook.md": oldCook, ...restBefore } = expected(corpusWithMira);
  expect(rest).toEqual(restBefore);
  expect(cook).toBe(oldCook!.replace("(../Crew/Mira.md)", "(Mira.md)"));

  // Links that have nothing to do with the move, whose short name then fits two notes.
  await put("Free.md", "");
  await put("Lone.md", "[[Cook|the cook]] and [c](Cook.md)\n");
  expect(await move("Free.md", "Maps/Cook.md")).toMatchObject({ updates: [{ path: "Lone.md" }, { path: "Lone.md" }] });
  expect(await fs.readFile(path.join(vault, "Lone.md"), "utf8")).toBe("[[Crew/Cook|the cook]] and [c](Crew/Cook.md)\n");
  expect(await obsidian.moves()).toEqual([]);
  expect(answers.join("\n")).not.toContain(base);
}, 60_000);

test("only a GM may use it, for the open vault, with a complete request", async () => {
  const { vaultId } = await get();
  const move = { kind: "move", source: "Log.md", destination: "Diary.md" };
  const bodies = {
    "/operations/connection": { vaultId },
    "/operations/preview": { vaultId, ...move },
    "/operations/commit": { vaultId, operationId: "x" },
    "/operations/recover": { vaultId, operationId: "x", action: "keep" },
  };
  const player = (await createPlayer()).token;
  await agent.get("/api/notes/operations").expect(401);
  await asToken(agent.get("/api/notes/operations"), player).expect(403);
  for (const url of ["/api/notes/trash", "/api/notes/images"]) {
    await agent.get(url).expect(401);
    await asToken(agent.get(url), player).expect(403);
  }
  for (const [url, body] of Object.entries(bodies)) {
    await agent.post("/api/notes" + url).send(body).expect(401);
    await asToken(agent.post("/api/notes" + url), player).send(body).expect(403);
    await post(url, { ...body, vaultId: "0".repeat(64) }, 412);
    await post(url, {}, 400);
  }
  await post("/operations/preview", { vaultId, ...move, kind: "remove" }, 400);
  for (const sources of [undefined, "Log.md", [], [1], Array.from({ length: 101 }, (_, i) => `${i}.md`)]) {
    await post("/operations/preview", { vaultId, kind: "trash", sources }, 400);
  }
  await post("/operations/preview", { vaultId, kind: "restore" }, 400);
  await post("/operations/preview", { vaultId: "0".repeat(64), kind: "trash", sources: ["Log.md"] }, 412);
  await post("/operations/recover", { ...bodies["/operations/recover"], action: "again" }, 400);
  await post("/operations/recover", bodies["/operations/recover"], 404);
  expect(await post("/operations/commit", bodies["/operations/commit"], 409)).toMatchObject({ code: "look-again" });
  expect(await fs.readdir(vault)).toEqual([".obsidian", "Crew", "Log.md"]);
  expect(await obsidian.moves()).toEqual([]);
});

test("a rename that a stopped server had begun is finished, so it asks nothing of the GM afterwards", async () => {
  const other = forkAiServer();
  try {
    const [port] = await once(other, "message") as [number];
    const send = async <T>(url: string, body: object) => (await fetch(`http://127.0.0.1:${port}/api/notes/operations/${url}`, {
      method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(body),
    })).json() as Promise<T>;
    const { vaultId } = await get();
    const { id } = await send<NoteOperationPreviewDTO>("preview", { vaultId, kind: "move", source: "Crew/Captain.md", destination: "Crew/Skipper.md" });
    // Answered once it is recorded. The files are moved after that.
    expect(await send<NoteOperationDTO>("commit", { vaultId, operationId: id })).toMatchObject({ id, state: "running" });
    const ended = once(other, "exit") as Promise<[number | null]>;
    other.kill("SIGTERM");
    expect((await ended)[0]).toBe(0);
    expect((await get()).operation).toMatchObject({ id, state: "verified" });
    expect(await fs.readFile(path.join(vault, "Log.md"), "utf8")).toBe("[[Skipper]]\n");
  } finally {
    other.kill("SIGKILL");
  }
}, 20_000);
