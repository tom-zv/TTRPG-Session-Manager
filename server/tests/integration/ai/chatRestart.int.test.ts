import { fork, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AiChatSnapshot } from "shared/domain/ai/chat.js";
import { vaultIdentity } from "src/api/notes/vaultStore.js";
import { corePool } from "src/db.js";
import { isOver, lastAnswer, newChat, openAiBrowser, readChat, send, setUpAiDesk, textOf, waitForChat, type AiDesk } from "../../support/aiChat.js";
import { isAlive } from "../../support/scriptedAgent.js";

const childFile = fileURLToPath(new URL("../../fixtures/aiServerChild.ts", import.meta.url));
let desk: AiDesk;
let child: ChildProcess | null = null;
beforeEach(async () => { desk = await setUpAiDesk(); });
afterEach(async () => {
  child?.kill("SIGKILL");
  await desk.clear();
});

/** Starts another server. Later this process is the next server: it would keep what it made in memory. */
async function startOther(extraEnv: Record<string, string> = {}) {
  child = fork(childFile, { cwd: path.resolve(childFile, "../../.."), execArgv: ["--import", "tsx"], env: { ...process.env, ...extraEnv } });
  const [port] = await once(child, "message") as [number];
  const browser = await openAiBrowser();
  const headers = { ...browser.headers, Authorization: `Bearer ${browser.gm.token}`, "Content-Type": "application/json" };
  const get = (route: string) => fetch(`http://127.0.0.1:${port}/api/ai/${route}`, { headers });
  const post = (route: string, body: object) => fetch(`http://127.0.0.1:${port}/api/ai/${route}`, { method: "POST", headers, body: JSON.stringify(body) });
  const createChat = async () => ((await (await post("chats", { area: "notes" })).json()) as AiChatSnapshot).chat.id;
  const readOtherChat = async (chatId: string) => ((await (await get(`chats/${chatId}`)).json()) as AiChatSnapshot).chat;
  return { browser, child, get, post, createChat, readOtherChat };
}

/** Starts another server and asks it something. */
async function askOther(text: string) {
  const { browser, child: started, post, createChat } = await startOther();
  const chat = await createChat();
  expect((await post(`chats/${chat}/prompts`, { id: randomUUID(), text })).status).toBe(204);
  return { browser, chat, child: started };
}

test.each(["SIGKILL", "SIGTERM"] as const)("an answer cut off by the server's end (%s) is kept so far, leaves no program, and the chat goes on", async signal => {
  const { browser, chat, child: other } = await askOther("say: The guild\nwait: 1500\nsay: owns\nhang");
  await vi.waitFor(async () => {
    const [rows] = await corePool.query("SELECT content FROM core.agent_messages WHERE role = 'answer'");
    // A clean end stores the rest itself. After a kill only what was stored once a second is there.
    expect(JSON.stringify(rows)).toContain(signal === "SIGKILL" ? "owns" : "The guild");
  }, 8000);
  const { pid } = (await desk.scripted.log("start"))[0]!;
  other.kill(signal);
  await once(other, "exit");
  await vi.waitFor(() => expect(isAlive(pid)).toBe(false), 5000);

  const { chat: found } = (await browser.get(`/api/ai/chats/${chat}`).expect(200)).body as AiChatSnapshot;
  expect(found.state).toBe("idle");
  expect(lastAnswer(found).state).toBe("interrupted");
  expect(textOf(lastAnswer(found))).toMatch(/^The guild/);
  await send(browser, chat, "say: Go on").expect(204);
  await waitForChat(browser, chat, isOver);
  expect(textOf(lastAnswer(await readChat(browser, chat)))).toBe("Go on");
  // The provider's own conversation goes on: nothing is told again.
  expect(await desk.scripted.log("resume")).toHaveLength(1);
  expect((await desk.scripted.log("prompt")).at(-1)?.texts).toEqual(["say: Go on"]);
});

test("a server killed after an edit has the note in its list with the old text, and Undo works", async () => {
  await fs.writeFile(path.join(desk.vault, "Gone.md"), "# Gone\n");
  const { browser, chat, child: other } = await askOther("edit: Towns/Saltmere.md | One.\nremove: Gone.md\nhang");
  await vi.waitFor(async () => {
    const [rows] = await corePool.query("SELECT state FROM core.agent_changes");
    expect(rows).toEqual([{ state: "open" }, { state: "open" }]);
  }, 8000);
  other.kill("SIGKILL");
  await once(other, "exit");
  const answer = lastAnswer(await readChat(browser, chat));
  expect(answer).toMatchObject({ state: "interrupted", isMissingChanges: true });
  expect(answer.changes?.map(({ path: note, kind }) => `${kind} ${note}`).sort()).toEqual(["changed Towns/Saltmere.md", "deleted Gone.md"]);
  await browser.post(`/api/ai/chats/${chat}/changes/undo`, { changes: answer.changes!.map(({ id }) => id) }).expect(200);
  expect(await fs.readFile(path.join(desk.vault, "Towns/Saltmere.md"), "utf8")).toBe("# Saltmere\n");
  expect(await fs.readFile(path.join(desk.vault, "Gone.md"), "utf8")).toBe("# Gone\n");
});

test("a note named just before the kill is compared when the chat is read: unchanged it is not listed, and another text is never replaced", async () => {
  await fs.writeFile(path.join(desk.vault, "Same.md"), "# Same\n");
  const { browser, chat, child: other } = await askOther("say: x\nhang");
  const answerId = await vi.waitFor(async () => {
    const [rows] = await corePool.query("SELECT id FROM core.agent_messages WHERE role = 'answer' AND content LIKE '%x %'");
    expect(rows).toHaveLength(1);
    return (rows as { id: string }[])[0]!.id;
  }, 8000);
  other.kill("SIGKILL");
  await once(other, "exit");
  // As the server leaves it between the agent's announcement and the next look.
  for (const [note, text] of [["Same.md", "# Same\n"], ["Towns/Saltmere.md", "# Saltmere before\n"]] as const) {
    await corePool.query(
      "INSERT INTO core.agent_changes (answer_id, vault_id, path, kind, state, before_text, added, removed) VALUES (?, ?, ?, 'changed', 'draft', ?, 0, 0)",
      [answerId, vaultIdentity(desk.vault), note, Buffer.from(text)]);
  }
  const { changes } = lastAnswer(await readChat(browser, chat));
  expect(changes).toMatchObject([{ path: "Towns/Saltmere.md", state: "edited" }]);
  const { body } = await browser.post(`/api/ai/chats/${chat}/changes/undo`, { changes: [changes![0]!.id] }).expect(200);
  expect(body.changes).toEqual([{ id: changes![0]!.id, state: "edited" }]);
  expect(await fs.readFile(path.join(desk.vault, "Towns/Saltmere.md"), "utf8")).toBe("# Saltmere\n");
});

test("a note named just before the kill is still listed when the vault was away as the chat was first read", async () => {
  const { browser, chat, child: other } = await askOther("say: x\nhang");
  const answerId = await vi.waitFor(async () => {
    const [rows] = await corePool.query("SELECT id FROM core.agent_messages WHERE role = 'answer' AND content LIKE '%x %'");
    expect(rows).toHaveLength(1);
    return (rows as { id: string }[])[0]!.id;
  }, 8000);
  other.kill("SIGKILL");
  await once(other, "exit");
  await corePool.query(
    "INSERT INTO core.agent_changes (answer_id, vault_id, path, kind, state, before_text, added, removed) VALUES (?, ?, 'Towns/Saltmere.md', 'changed', 'draft', ?, 0, 0)",
    [answerId, vaultIdentity(desk.vault), Buffer.from("# Saltmere before\n")]);

  await fs.rename(desk.vault, `${desk.vault}-away`);
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    const answer = lastAnswer(await readChat(browser, chat));
    expect(answer).toMatchObject({ state: "interrupted", isMissingChanges: true });
    expect(answer.changes ?? []).toEqual([]);
  } finally {
    logged.mockRestore();
    await fs.rename(`${desk.vault}-away`, desk.vault);
  }
  // More chats than are kept in memory, so that it is read from the database again.
  for (let count = 0; count < 25; count += 1) await newChat(browser);
  expect(lastAnswer(await readChat(browser, chat)).changes).toMatchObject([{ path: "Towns/Saltmere.md", state: "edited" }]);
});

test("a server ended by SIGTERM after an ignored stop finishes the last comparison so the late edit is listed", async () => {
  await desk.scripted.behave({ stubborn: true });
  const { browser, child: otherServer, post, createChat, readOtherChat } = await startOther({ AI_TEST_STOP_MS: "150" });
  const [deaf, other] = [await createChat(), await createChat()];
  expect((await post(`chats/${other}/prompts`, { id: randomUUID(), text: "ask: hold\nsay: done" })).status).toBe(204);
  const approval = await vi.waitFor(async () => {
    const found = (await readOtherChat(other)).approvals[0];
    expect(found).toBeDefined();
    return found!;
  }, 8000);
  expect((await post(`chats/${deaf}/prompts`, { id: randomUUID(), text: "say: x\nignore" })).status).toBe(204);
  await vi.waitFor(async () => expect(lastAnswer(await readOtherChat(deaf)).parts.length).toBeGreaterThan(0), 8000);

  expect((await post(`chats/${deaf}/stop`, { answerId: lastAnswer(await readOtherChat(deaf)).id })).status).toBe(204);
  await vi.waitFor(async () => expect(lastAnswer(await readOtherChat(deaf)).state).toBe("stopped"), 8000);

  // Let the other chat finish: no turn runs now, only the retired stubborn agent is still alive.
  expect((await post(`chats/${other}/approvals/${approval.id}`, { choiceId: "once" })).status).toBe(204);
  await vi.waitFor(async () => expect(isOver(await readOtherChat(other))).toBe(true), 8000);

  await fs.writeFile(path.join(desk.vault, "Towns/Saltmere.md"), "# Saltmere\nAfter the stop.\n");
  otherServer.kill("SIGTERM");
  const [code] = await once(otherServer, "exit") as [number | null];
  expect(code).toBe(0);

  const answer = lastAnswer(await readChat(browser, deaf));
  expect(answer.changes).toMatchObject([{ path: "Towns/Saltmere.md", kind: "changed", state: "open" }]);
}, 15_000);
