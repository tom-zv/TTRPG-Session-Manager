import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { AiChatSnapshot } from "shared/domain/ai/chat.js";
import { agentTimings, closeRuntimes } from "src/ai/providers.js";
import aiChatModel from "src/api/ai/chats/aiChatModel.js";
import { corePool } from "src/db.js";
import {
  isOver, lastAnswer, newChat, openAiBrowser, readChat, send, setUpAiDesk, textOf, waitForChat, type AiDesk,
} from "../../support/aiChat.js";
import { createAiGm } from "../../support/aiLock.js";
import { asToken, createHttpAgent } from "../../support/http.js";
import { isAlive } from "../../support/scriptedAgent.js";

let agent: ReturnType<typeof createHttpAgent>;
let desk: AiDesk;
const timings = { ...agentTimings };
beforeEach(async () => {
  agent = createHttpAgent();
  desk = await setUpAiDesk();
});
afterEach(async () => {
  await desk.clear();
  Object.assign(agentTimings, timings);
});

describe("trouble with the agent", () => {
  test("a crash, a silent start, a missing program and no sign-in say what to do, and the next prompt works", async () => {
    const browser = await openAiBrowser();
    const chat = await newChat(browser);
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const tryOnce = async (text: string) => {
      await send(browser, chat, text).expect(204);
      return lastAnswer(await waitForChat(browser, chat, isOver));
    };
    try {
      expect(await tryOnce("say: so far\ncrash")).toMatchObject({
        state: "failed", parts: [{ text: "so far " }], notice: { title: "Claude stopped working", detail: "scripted agent: fell over", canRetry: true },
      });
      expect(await tryOnce("say: back")).toMatchObject({ state: "done" });

      await desk.scripted.behave({ signedOut: true });
      expect(await tryOnce("say: hello")).toMatchObject({ state: "failed", notice: { title: "Claude is not signed in", command: "claude auth login" } });
      await desk.scripted.behave({});
      expect(await tryOnce("say: hello")).toMatchObject({ state: "done" });

      await tryOnce("crash");
      await desk.scripted.behave({ start: "hang" });
      // A program that hangs takes all of this, so only this start gets so little.
      agentTimings.startMs = 300;
      expect(await tryOnce("say: hello")).toMatchObject({ state: "failed", notice: { title: "Claude does not answer" } });
      agentTimings.startMs = timings.startMs;
      await desk.scripted.behave({});

      vi.stubEnv("AI_CLAUDE_COMMAND", "/nowhere/agent");
      expect((await browser.get("/api/ai/providers")).body).toMatchObject({ providers: [{ id: "claude", isRunning: false, problem: { title: "Claude was not found" } }, { problem: null }, { id: "codex" }] });
      expect(await tryOnce("say: hello")).toMatchObject({ state: "failed", notice: { title: "Claude was not found", command: expect.stringContaining("npm install") } });
      vi.stubEnv("AI_CLAUDE_COMMAND", desk.scripted.command);
      expect(await tryOnce("say: hello")).toMatchObject({ state: "done" });
      expect((await browser.get("/api/ai/providers")).body).toMatchObject({ providers: [{ isRunning: true, problem: null }, { isRunning: false }, { isRunning: false }] });
      // Neither what was asked nor what the program wrote reaches the server's log.
      expect(JSON.stringify(logged.mock.calls)).not.toMatch(/fell over|so far|hello/);
    } finally {
      logged.mockRestore();
    }
  });

  test("a conversation the provider forgot goes on with the text of it, and says so", async () => {
    const browser = await openAiBrowser();
    const chat = await newChat(browser);
    await send(browser, chat, "say: The guild is broke").expect(204);
    await waitForChat(browser, chat, isOver);
    await send(browser, chat, "crash").expect(204);
    await waitForChat(browser, chat, isOver);
    await desk.scripted.forget();
    await send(browser, chat, "say: Yes").expect(204);
    const { messages } = await waitForChat(browser, chat, isOver);
    expect(messages.map(({ role }) => role)).toEqual(["user", "answer", "user", "answer", "switch", "user", "answer"]);
    expect(messages[4]).toMatchObject({ carried: true, label: expect.stringContaining("Claude no longer had this conversation") });
    expect((await desk.scripted.log("prompt")).at(-1)?.texts).toEqual([expect.stringContaining("The guild is broke"), "say: Yes"]);
    const [rows] = await corePool.query("SELECT role FROM core.agent_messages WHERE chat_id = ? ORDER BY position", [chat]);
    expect((rows as { role: string }[]).map(({ role }) => role)).toEqual(messages.map(({ role }) => role));
  });

  test("the switch ends its program, which had none of the server's settings", async () => {
    const browser = await openAiBrowser();
    const chat = await newChat(browser);
    await send(browser, chat, "hang").expect(204);
    const [start] = await vi.waitFor(async () => {
      expect(await desk.scripted.log("prompt")).toHaveLength(1);
      return desk.scripted.log("start");
    }, 5000);
    const { DB_PASSWORD } = process.env;
    expect(DB_PASSWORD).toBeTruthy();
    expect(JSON.stringify(start!.env)).not.toContain(DB_PASSWORD);
    expect(Object.keys(start!.env).filter(name => /^(DB_|NOTES_|AI_|APP_|NODE_ENV)/.test(name))).toEqual([]);
    await asToken(agent.patch("/api/users/me/preferences"), browser.gm.token).send({ ai: { enabled: false } }).expect(200);
    await vi.waitFor(() => expect(isAlive(start!.pid)).toBe(false), 6000);
  });
});

describe("a forgotten conversation", () => {
  async function forgottenChat() {
    const browser = await openAiBrowser();
    const chat = await newChat(browser);
    await send(browser, chat, "say: The guild is broke").expect(204);
    await waitForChat(browser, chat, isOver);
    await closeRuntimes();
    await desk.scripted.forget();
    const original = (await desk.scripted.log("new"))[0]!.sessionId;
    const storedSession = async () => (await aiChatModel.findChat(corePool, chat))!.provider_session_id;
    await vi.waitFor(async () => expect(await storedSession()).toBe(original));
    return { browser, chat, original, storedSession };
  }

  test.each([
    { order: "crash", state: "failed" },
    { order: "hang", state: "stopped" },
  ])("a replacement that $state before its first update carries history on reload without a second notice or resume", async ({ order, state }) => {
    const { browser, chat, original, storedSession } = await forgottenChat();
    await send(browser, chat, order).expect(204);
    await vi.waitFor(async () => expect(await desk.scripted.log("prompt")).toHaveLength(2), 5000);
    expect.soft(await storedSession()).toBeNull();
    if (order === "hang") {
      await browser.post(`/api/ai/chats/${chat}/stop`, { answerId: lastAnswer(await readChat(browser, chat)).id }).expect(204);
    }
    const ended = await waitForChat(browser, chat, isOver);
    expect(lastAnswer(ended)).toMatchObject({ state, parts: [] });
    expect(ended.messages[2]).toMatchObject({ role: "switch", carried: true, label: expect.stringContaining("Claude no longer had this conversation") });
    expect((await desk.scripted.log("prompt"))[1]!.texts).toEqual([expect.stringContaining("The guild is broke"), order]);
    expect.soft(await storedSession()).toBeNull();

    const snapshot = async () => (await browser.get(`/api/ai/chats/${chat}`).expect(200)).body as AiChatSnapshot;
    const { run } = await snapshot();
    for (let count = 0; count < 25; count += 1) await newChat(browser);
    const reopened = await snapshot();
    expect(reopened.run).not.toBe(run);
    expect(reopened.chat.messages).toEqual(ended.messages);

    await send(browser, chat, "say: Back").expect(204);
    const recovered = await waitForChat(browser, chat, isOver);
    expect(textOf(lastAnswer(recovered))).toBe("Back");
    expect.soft((await desk.scripted.log("resume")).map(({ params }) => params.sessionId)).toEqual([original]);
    expect.soft(recovered.messages.map(({ role }) => role)).toEqual(["user", "answer", "switch", "user", "answer", "user", "answer"]);
    const retry = (await desk.scripted.log("prompt"))[2]!;
    expect(retry.texts).toEqual([expect.stringContaining(`Assistant:\nThe guild is broke\n\nUser:\n${order}`), "say: Back"]);
    expect(retry.texts[0]).not.toContain("say: Back");
    expect(retry.sessionId).toBe((await desk.scripted.log("new"))[2]!.sessionId);
    await vi.waitFor(async () => expect(await storedSession()).toBe(retry.sessionId));
  });

  test("a failed notice write leaves the old session and no notice until the next attempt succeeds", async () => {
    const { browser, chat, original, storedSession } = await forgottenChat();
    const { insertMessage } = aiChatModel;
    const write = vi.spyOn(aiChatModel, "insertMessage").mockImplementation(async (...args) => {
      await insertMessage(...args);
      if (args[2].role === "switch") throw new Error("Could not store the notice");
    });
    try {
      await send(browser, chat, "say: Lost?").expect(204);
      const failed = await waitForChat(browser, chat, isOver);
      expect(lastAnswer(failed).state).toBe("failed");
      expect(failed.messages.some(message => message.role === "switch")).toBe(false);
      expect((await aiChatModel.listMessages(corePool, chat)).some(message => message.role === "switch")).toBe(false);
      expect(await storedSession()).toBe(original);
    } finally {
      write.mockRestore();
    }
    await send(browser, chat, "say: Recovered").expect(204);
    const recovered = await waitForChat(browser, chat, isOver);
    expect(textOf(lastAnswer(recovered))).toBe("Recovered");
    expect(recovered.messages.filter(message => message.role === "switch")).toHaveLength(1);
    expect((await desk.scripted.log("resume")).map(({ params }) => params.sessionId)).toEqual([original, original]);
    const retry = (await desk.scripted.log("prompt")).at(-1)!;
    expect(retry.texts).toEqual([expect.stringContaining("say: Lost?"), "say: Recovered"]);
    await vi.waitFor(async () => expect(await storedSession()).toBe(retry.sessionId));
  });
});

describe("the notes during an answer", () => {
  test("cannot be moved or deleted, while saving and reading go on", async () => {
    vi.stubEnv("NOTES_BACKUP_DIR", path.join(desk.vault, "..", "backups"));
    vi.stubEnv("NOTES_MOVE_WITH", "app");
    await fs.mkdir(process.env.NOTES_BACKUP_DIR!);
    const browser = await openAiBrowser();
    const chat = await newChat(browser);
    const { body: tree } = await browser.get("/api/notes/operations").expect(200);
    const change = { kind: "move", source: "Towns/Saltmere.md", destination: "Towns/Brinehaven.md" };
    const preview = () => browser.post("/api/notes/operations/preview", { vaultId: tree.vaultId, ...change });
    const { body: ready } = await preview().expect(200);
    expect(ready.blockers).toEqual([]);

    await send(browser, chat, "edit: Towns/Saltmere.md | A secret.\nhang").expect(204);
    await vi.waitFor(async () => expect(await fs.readFile(path.join(desk.vault, "Towns/Saltmere.md"), "utf8")).toContain("A secret."), 5000);
    const refused = await browser.post("/api/notes/operations/commit", { vaultId: tree.vaultId, operationId: ready.id }).expect(409);
    expect(JSON.stringify(refused.body)).toContain("Stop the answer first");
    expect(JSON.stringify((await preview().expect(200)).body.blockers)).toContain("Stop the answer first");
    expect((await browser.get("/api/notes/operations").expect(200)).body.operation).toBeNull();
    const { body: note } = await browser.get("/api/notes/note?path=Towns%2FSaltmere.md").expect(200);
    expect(note.content).toContain("A secret.");

    await browser.post(`/api/ai/chats/${chat}/stop`, { answerId: lastAnswer(await readChat(browser, chat)).id }).expect(204);
    await waitForChat(browser, chat, isOver);
    expect((await preview().expect(200)).body.blockers).toEqual([]);
  });
});

test("the notes stay held while an agent that ignored its stop can still write", async () => {
  vi.stubEnv("NOTES_BACKUP_DIR", path.join(desk.vault, "..", "backups"));
  vi.stubEnv("NOTES_MOVE_WITH", "app");
  await fs.mkdir(process.env.NOTES_BACKUP_DIR!);
  agentTimings.stopMs = 200;
  await desk.scripted.behave({ stubborn: true });
  const browser = await openAiBrowser();
  const { body: tree } = await browser.get("/api/notes/operations").expect(200);
  const blockers = async (): Promise<string> => JSON.stringify((await browser.post("/api/notes/operations/preview", {
    vaultId: tree.vaultId, kind: "move", source: "Towns/Saltmere.md", destination: "Towns/Brinehaven.md",
  }).expect(200)).body.blockers);
  const [deaf, other] = [await newChat(browser), await newChat(browser)];
  await send(browser, deaf, "ignore").expect(204);
  await send(browser, other, "wait: 1000\nsay: done").expect(204);
  await vi.waitFor(async () => expect(await desk.scripted.log("prompt")).toHaveLength(2), 5000);
  await browser.post(`/api/ai/chats/${deaf}/stop`, { answerId: lastAnswer(await readChat(browser, deaf)).id }).expect(204);
  expect(lastAnswer(await waitForChat(browser, deaf, isOver)).state).toBe("stopped");
  expect(textOf(lastAnswer(await waitForChat(browser, other, isOver)))).toBe("done");

  // Both answers are over, and the program is told to end but has not.
  const { pid } = (await desk.scripted.log("start"))[0]!;
  const held = await blockers();
  expect(isAlive(pid)).toBe(true);
  expect(held).toContain("Stop the answer first");
  await vi.waitFor(async () => expect(await blockers()).toBe("[]"), 5000);
  expect(isAlive(pid)).toBe(false);
});

test("an ended answer that is still being stored is not read back from the database as interrupted", async () => {
  const browser = await openAiBrowser();
  const chat = await newChat(browser);
  const store = aiChatModel.setMessageContent;
  let goOn = () => {};
  const gate = new Promise<void>(resolve => { goOn = resolve; });
  const stored = vi.spyOn(aiChatModel, "setMessageContent").mockImplementation(async (...args) => {
    await gate;
    return store(...args);
  });
  try {
    await send(browser, chat, "say: kept").expect(204);
    await waitForChat(browser, chat, isOver);
    // More chats than are kept in memory.
    for (let count = 0; count < 25; count += 1) await newChat(browser);
    expect(lastAnswer(await readChat(browser, chat))).toMatchObject({ state: "done", parts: [{ text: "kept " }] });
  } finally {
    goOn();
    stored.mockRestore();
  }
});

test("a second GM's answers are none of the first one's business", async () => {
  // Two GMs, one program.
  const [one, two] = [await openAiBrowser(), await openAiBrowser(await createAiGm())];
  const [first, second] = [await newChat(one), await newChat(two)];
  await send(one, first, "hang").expect(204);
  await send(two, second, "wait: 500\nsay: done").expect(204);
  await asToken(agent.patch("/api/users/me/preferences"), one.gm.token).send({ ai: { enabled: false } }).expect(200);
  expect(textOf(lastAnswer(await waitForChat(two, second, isOver)))).toBe("done");
});
