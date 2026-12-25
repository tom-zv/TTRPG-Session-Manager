import { fork, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as wait } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { AiProvidersDTO } from "shared/DTO/ai/chats.js";
import type { AiChat, AiModelChoice, AiSwitchMark } from "shared/domain/ai/chat.js";
import { AI_READ_ONLY_INSTRUCTION } from "shared/domain/ai/library.js";
import { agentTimings } from "src/ai/providers.js";
import { settled } from "src/api/ai/catalog/catalogStore.js";
import aiChatModel from "src/api/ai/chats/aiChatModel.js";
import { corePool } from "src/db.js";
import {
  closeAiSockets, isOver, lastAnswer, newChat, openAiBrowser, readChat, send, setUpAiDesk, textOf, waitForChat,
  type AiBrowser, type AiDesk,
} from "../../support/aiChat.js";
import { createPlayer, factoryPassword } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";
import { isAlive, type ScriptedAgent } from "../../support/scriptedAgent.js";

const childFile = fileURLToPath(new URL("../../fixtures/aiServerChild.ts", import.meta.url));
const SMALL: AiModelChoice = { modelId: "small", options: { effort: "high" } };

let desk: AiDesk;
let browser: AiBrowser;
let child: ChildProcess | null = null;
const timings = { ...agentTimings };
beforeEach(async () => {
  desk = await setUpAiDesk();
  browser = await openAiBrowser();
});
afterEach(async () => {
  child?.kill("SIGKILL");
  child = null;
  closeAiSockets();
  await desk.clear();
  await Promise.all([settled("claude"), settled("antigravity")]);
  Object.assign(agentTimings, timings);
});

const choose = (chatId: string, providerId: string, choice: AiModelChoice = SMALL) =>
  browser.post(`/api/ai/chats/${chatId}/choice`, { providerId, ...choice });
const toOther = (chatId: string) => choose(chatId, "antigravity").expect(204);
const toClaude = (chatId: string) => choose(chatId, "claude").expect(204);

async function ask(chatId: string, text: string, rest: Parameters<typeof send>[3] = {}): Promise<AiChat> {
  const before = (await readChat(browser, chatId)).messages.length;
  await send(browser, chatId, text, rest).expect(204);
  return waitForChat(browser, chatId, chat => chat.messages.length > before && isOver(chat));
}
const textsOf = async (agent: ScriptedAgent) => (await agent.log("prompt")).map(({ texts }) => texts);
const marks = (chat: AiChat) => chat.messages.filter((message): message is AiSwitchMark => message.role === "switch");
const HANDOFF = "<conversation_handoff>";
const providers = async () => (await browser.get("/api/ai/providers").expect(200)).body as AiProvidersDTO;
const row = async (chatId: string) => {
  const [rows] = await corePool.query("SELECT provider, provider_session_id, details FROM core.agent_chats WHERE id = ?", [chatId]);
  return (rows as { provider: string; provider_session_id: string | null; details: Record<string, unknown> | null }[])[0]!;
};

describe("the switch", () => {
  test("waits for the next message, which the other agent gets after the conversation; back again it starts anew", async () => {
    const chat = await newChat(browser);
    await ask(chat, "say: The guild is broke");
    await toOther(chat);
    // Nothing is started or written, and the chat stays with its agent.
    let shown = await readChat(browser, chat);
    expect(shown).toMatchObject({ providerId: "claude", next: { providerId: "antigravity", choice: SMALL } });
    expect(shown.messages).toHaveLength(2);
    expect(await desk.antigravity.log("start")).toEqual([]);

    shown = await ask(chat, "say: Who owes whom?");
    expect(shown).toMatchObject({ providerId: "antigravity", choice: SMALL });
    expect(shown.next).toBeUndefined();
    expect(shown.messages.map(({ role }) => role)).toEqual(["user", "answer", "switch", "user", "answer"]);
    expect(marks(shown)[0]).toMatchObject({ label: "Scripted Large → Antigravity", carried: true });
    const [first] = await textsOf(desk.antigravity);
    expect(first).toHaveLength(2);
    expect(first![0]).toContain(HANDOFF);
    expect(first![0]).toContain("User:\nsay: The guild is broke");
    expect(first![0]).not.toContain("Who owes whom?");
    expect(first![1]).toBe("say: Who owes whom?");
    expect((await desk.antigravity.log("prompt"))[0]).toMatchObject({ model: "small", effort: "high", mode: "auto" });
    expect(await desk.scripted.log("prompt")).toHaveLength(1);
    expect(await row(chat)).toMatchObject({ provider: "antigravity", provider_session_id: (await desk.antigravity.log("new"))[0]!.sessionId });

    // Only once: its own session has it from then on.
    await ask(chat, "say: And then?");
    expect((await textsOf(desk.antigravity))[1]).toEqual(["say: And then?"]);

    await toClaude(chat);
    shown = await ask(chat, "say: Back");
    expect(marks(shown).map(({ label }) => label)).toEqual(["Scripted Large → Antigravity", "Scripted Small → Scripted Small (Claude)"]);
    // A new session, not the one of before: that one lacks what came since.
    expect(await desk.scripted.log("new")).toHaveLength(2);
    expect(await desk.scripted.log("resume")).toEqual([]);
    const back = (await textsOf(desk.scripted))[1]!;
    for (const said of ["The guild is broke", "Who owes whom?", "And then?"]) expect(back[0]).toContain(said);
    expect(back[1]).toBe("say: Back");
    expect(await desk.antigravity.log("prompt")).toHaveLength(2);
  });

  test("leaves a command of the agent at the start of the first message", async () => {
    const chat = await newChat(browser);
    await ask(chat, "say: Before");
    await toOther(chat);
    await ask(chat, "/review Towns/Saltmere.md");
    const [texts] = await textsOf(desk.antigravity);
    expect(texts![0]).toBe("/review Towns/Saltmere.md");
    expect(texts!.at(-1)).toContain(HANDOFF);
  });

  test("of a chat nothing was asked in leaves no mark", async () => {
    const chat = await newChat(browser);
    await toOther(chat);
    const shown = await ask(chat, "say: Hello");
    expect(shown.providerId).toBe("antigravity");
    expect(shown.messages.map(({ role }) => role)).toEqual(["user", "answer"]);
    expect((await textsOf(desk.antigravity))[0]).toEqual(["say: Hello"]);
  });

  test("is refused during an answer, and to an agent nobody knows", async () => {
    const chat = await newChat(browser);
    await send(browser, chat, "hang").expect(204);
    await choose(chat, "antigravity").expect(409);
    await browser.post(`/api/ai/chats/${chat}/stop`, { answerId: lastAnswer(await readChat(browser, chat)).id }).expect(204);
    await waitForChat(browser, chat, isOver);
    await choose(chat, "nobody").expect(404);
    expect((await readChat(browser, chat)).next).toBeUndefined();
  });

  test("taken back leaves no trace", async () => {
    const chat = await newChat(browser);
    await ask(chat, "say: Before");
    await choose(chat, "claude").expect(204);
    const before = await row(chat);
    await toOther(chat);
    await choose(chat, "claude").expect(204);
    expect((await readChat(browser, chat)).next).toBeUndefined();
    expect(await row(chat)).toEqual(before);
    const shown = await ask(chat, "say: After");
    expect(marks(shown)).toEqual([]);
    expect(await desk.antigravity.log("start")).toEqual([]);
    expect(await desk.scripted.log("new")).toHaveLength(1);
  });

  test("sent twice with one id runs once, with one mark", async () => {
    const chat = await newChat(browser);
    await ask(chat, "say: Before");
    await toOther(chat);
    const id = randomUUID();
    const twice = () => browser.post(`/api/ai/chats/${chat}/prompts`, { id, text: "say: Once" }).expect(204);
    await Promise.all([twice(), twice()]);
    await waitForChat(browser, chat, shown => shown.messages.length === 5 && isOver(shown));
    await twice();
    const shown = await readChat(browser, chat);
    expect(marks(shown)).toHaveLength(1);
    expect(shown.messages).toHaveLength(5);
    expect(await desk.antigravity.log("prompt")).toHaveLength(1);
  });

  test("labels the model of the agent once it has told them", async () => {
    await browser.post("/api/ai/providers/antigravity/refresh", { area: "notes" }).expect(200);
    const chat = await newChat(browser);
    await ask(chat, "say: Before");
    await toOther(chat);
    expect(marks(await ask(chat, "say: After"))[0]!.label).toBe("Scripted Large → Scripted Small (Antigravity)");
  });
});

describe("a message after a switch that fails", () => {
  /** A chat that talked to Claude and waits for the other agent. */
  async function waiting(): Promise<string> {
    const chat = await newChat(browser);
    await ask(chat, "say: The guild is broke");
    await toOther(chat);
    return chat;
  }
  /** The next one carries the conversation again. */
  async function carriesOn(chat: string, agent: ScriptedAgent, text = "say: Again") {
    const shown = await ask(chat, text);
    const texts = (await textsOf(agent)).at(-1)!;
    expect(texts[0]).toContain("The guild is broke");
    expect(texts[1]).toBe(text);
    return shown;
  }

  test.each([
    ["without its program", async () => { vi.stubEnv("AI_ANTIGRAVITY_COMMAND", "/nowhere/agy"); }, "Antigravity was not found"],
    ["not signed in", async () => desk.antigravity.behave({ signedOut: true }), "Antigravity is not signed in"],
  ])("%s loses nothing, and the next one goes to that agent or back", async (_name, break_, title) => {
    const chat = await waiting();
    await break_();
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const failed = await ask(chat, "say: Lost?");
    logged.mockRestore();
    expect(lastAnswer(failed)).toMatchObject({ state: "failed", notice: { title } });
    expect(failed.providerId).toBe("antigravity");
    expect(await row(chat)).toMatchObject({ provider: "antigravity", provider_session_id: null });
    await desk.antigravity.behave({});
    vi.stubEnv("AI_ANTIGRAVITY_COMMAND", desk.antigravity.command);
    const shown = await carriesOn(chat, desk.antigravity);
    expect(marks(shown)).toHaveLength(1);
    expect((await textsOf(desk.antigravity)).at(-1)![0]).toContain("say: Lost?");

    // And the same when it goes back instead.
    const other = await waiting();
    await desk.antigravity.behave({ signedOut: true });
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    await ask(other, "say: Lost?");
    quiet.mockRestore();
    await toClaude(other);
    await carriesOn(other, desk.scripted);
    expect((await textsOf(desk.scripted)).at(-1)![0]).toContain("say: Lost?");
  });

  test("stopped before its session opened carries the conversation again", async () => {
    const chat = await waiting();
    await desk.antigravity.behave({ start: "hang" });
    await send(browser, chat, "say: Lost?").expect(204);
    await browser.post(`/api/ai/chats/${chat}/stop`, { answerId: lastAnswer(await readChat(browser, chat)).id }).expect(204);
    await waitForChat(browser, chat, isOver);
    await desk.antigravity.behave({});
    expect((await carriesOn(chat, desk.antigravity)).providerId).toBe("antigravity");
  });
});

test("a server killed in the first answer of the other agent loses nothing", async () => {
  await desk.antigravity.behave({ start: "hang" });
  child = fork(childFile, { cwd: path.resolve(childFile, "../../.."), execArgv: ["--import", "tsx"], env: process.env });
  const [port] = await once(child, "message") as [number];
  const headers = { ...browser.headers, Authorization: `Bearer ${browser.gm.token}`, "Content-Type": "application/json" };
  const post = (route: string, body: object) => fetch(`http://127.0.0.1:${port}/api/ai/${route}`, { method: "POST", headers, body: JSON.stringify(body) });
  const { chat: { id: chat } } = await (await post("chats", { area: "notes" })).json() as { chat: AiChat };
  expect((await post(`chats/${chat}/prompts`, { id: randomUUID(), text: "say: The guild is broke" })).status).toBe(204);
  await vi.waitFor(async () => expect((await desk.scripted.log("prompt"))).toHaveLength(1), 5000);
  await vi.waitFor(async () => expect((await row(chat)).provider_session_id).not.toBeNull(), 5000);
  expect((await post(`chats/${chat}/choice`, { providerId: "antigravity", ...SMALL })).status).toBe(204);
  expect((await post(`chats/${chat}/prompts`, { id: randomUUID(), text: "say: Lost?" })).status).toBe(204);
  child.kill("SIGKILL");
  await once(child, "exit");
  await desk.antigravity.behave({});

  const found = await readChat(browser, chat);
  expect(found.providerId).toBe("antigravity");
  expect(lastAnswer(found).state).toBe("interrupted");
  await ask(chat, "say: Again");
  const texts = (await textsOf(desk.antigravity)).at(-1)!;
  expect(texts[0]).toContain("The guild is broke");
  expect(texts[0]).toContain("say: Lost?");
});

test("a waiting switch outlives the server, another browser shows it, and it is taken back there", async () => {
  child = fork(childFile, { cwd: path.resolve(childFile, "../../.."), execArgv: ["--import", "tsx"], env: process.env });
  const [port] = await once(child, "message") as [number];
  const headers = { ...browser.headers, Authorization: `Bearer ${browser.gm.token}`, "Content-Type": "application/json" };
  const post = (route: string, body: object) => fetch(`http://127.0.0.1:${port}/api/ai/${route}`, { method: "POST", headers, body: JSON.stringify(body) });
  const { chat: { id: chat } } = await (await post("chats", { area: "notes" })).json() as { chat: AiChat };
  expect((await post(`chats/${chat}/choice`, { providerId: "antigravity", ...SMALL })).status).toBe(204);
  child.kill("SIGTERM");
  await once(child, "exit");

  // Signed in once more, as on another device.
  const { body: signedIn } = await createHttpAgent().post("/api/auth/login").send({ username: browser.gm.user.username, password: factoryPassword }).expect(200);
  const other = await openAiBrowser(browser.gm, signedIn.session.token as string);
  expect((await readChat(other, chat)).next).toEqual({ providerId: "antigravity", choice: SMALL });
  await other.post(`/api/ai/chats/${chat}/choice`, { providerId: "claude", ...SMALL }).expect(204);
  expect((await readChat(other, chat)).next).toBeUndefined();
});

test("a server that ends with both answering leaves neither program", async () => {
  child = fork(childFile, { cwd: path.resolve(childFile, "../../.."), execArgv: ["--import", "tsx"], env: process.env });
  const [port] = await once(child, "message") as [number];
  const headers = { ...browser.headers, Authorization: `Bearer ${browser.gm.token}`, "Content-Type": "application/json" };
  const post = (route: string, body: object) => fetch(`http://127.0.0.1:${port}/api/ai/${route}`, { method: "POST", headers, body: JSON.stringify(body) });
  const start = async (providerId: string) => {
    const { chat: { id } } = await (await post("chats", { area: "notes", providerId })).json() as { chat: AiChat };
    expect((await post(`chats/${id}/prompts`, { id: randomUUID(), text: "hang" })).status).toBe(204);
  };
  await start("claude");
  await start("antigravity");
  await vi.waitFor(async () => {
    expect(await desk.scripted.log("prompt")).toHaveLength(1);
    expect(await desk.antigravity.log("prompt")).toHaveLength(1);
  }, 5000);
  const started = [...await desk.scripted.log("start"), ...await desk.antigravity.log("start")].map(({ pid }) => pid);
  expect(started).toHaveLength(2);
  child.kill("SIGTERM");
  await once(child, "exit");
  await vi.waitFor(() => expect(started.filter(isAlive)).toEqual([]), 5000);
});

describe("what is stored of a switch when writes overlap", () => {
  /** The next write of the details takes long. */
  const slowNext = () => {
    const { setDetails } = aiChatModel;
    vi.spyOn(aiChatModel, "setDetails").mockImplementationOnce(async (...args) => {
      await wait(300);
      return setDetails(...args);
    });
  };
  afterEach(() => { vi.restoreAllMocks(); });

  test("the later of two picks stays", async () => {
    const chat = await newChat(browser);
    await ask(chat, "say: Before");
    await vi.waitFor(async () => expect((await row(chat)).details).toMatchObject({ failed: false }));
    slowNext();
    const first = toOther(chat).then(() => {});
    await vi.waitFor(async () => expect((await readChat(browser, chat)).next).toBeDefined());
    await Promise.all([first, toClaude(chat)]);
    expect((await row(chat)).details).not.toHaveProperty("next");
    expect((await providers()).newChatProviderId).toBe("claude");
  });

  test("a message sent while the pick is stored leaves no waiting switch behind", async () => {
    const chat = await newChat(browser);
    await ask(chat, "say: Before");
    await vi.waitFor(async () => expect((await row(chat)).details).toMatchObject({ failed: false }));
    slowNext();
    const picked = toOther(chat).then(() => {});
    await vi.waitFor(async () => expect((await readChat(browser, chat)).next).toBeDefined());
    await Promise.all([picked, send(browser, chat, "say: on\nhang").expect(204)]);
    expect(await row(chat)).toMatchObject({ provider: "antigravity" });
    expect((await row(chat)).details).not.toHaveProperty("next");
  });

  test("the end of an answer, stored late, does not take back the pick after it", async () => {
    const chat = await newChat(browser);
    slowNext();
    await ask(chat, "say: Before");
    await toOther(chat);
    await wait(400);
    expect((await row(chat)).details).toMatchObject({ next: { providerId: "antigravity" } });
  });
});

test("a chat whose agent is not there any more says so, blocks nothing, and goes on with another", async () => {
  const id = randomUUID();
  await aiChatModel.insertChat(corePool, { id, user_id: browser.gm.user.id, area: "notes", provider: "removed", created_at: new Date() });
  await aiChatModel.insertMessage(corePool, id, { position: 1, id: randomUUID(), role: "user", content: JSON.stringify({ text: "The guild is broke" }) });
  await aiChatModel.insertMessage(corePool, id, { position: 2, id: randomUUID(), role: "answer", content: JSON.stringify({ parts: [], state: "done" }) });
  for (const text of ["say: Hello", "say: Hello again"]) {
    expect((await send(browser, id, text).expect(400)).body.message).toBe("The agent of this chat is not there any more. Choose a model of another one to go on.");
  }
  await toClaude(id);
  const shown = await ask(id, "say: Hello");
  expect(textOf(lastAnswer(shown))).toBe("Hello");
  expect(marks(shown)[0]!.label).toBe("removed → Claude");
  expect((await textsOf(desk.scripted))[0]![0]).toContain("The guild is broke");
});

describe("what goes with a message after a switch", () => {
  const note = async (notePath: string, content: string) => {
    const file = path.join(desk.vault, notePath);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, content);
  };

  test("a read-only profile and its instructions are in the other agent's first session", async () => {
    await note("Agent Client/Profiles/Canon.md", "---\nreadOnly: true\n---\nSpeak as a keeper of canon.");
    const chat = await newChat(browser);
    await ask(chat, "say: Before", { profile: "Agent Client/Profiles/Canon.md" });
    await toOther(chat);
    await ask(chat, "say: After");
    expect((await desk.antigravity.log("new"))[0]!.params.systemPrompt?.content.map(({ text }) => text)).toContain("Speak as a keeper of canon.");
    expect((await desk.antigravity.log("prompt"))[0]).toMatchObject({ mode: "default" });
    expect((await textsOf(desk.antigravity))[0]).toContain(AI_READ_ONLY_INSTRUCTION);
  });

  test("a picture is judged by the agent that will answer", async () => {
    await desk.antigravity.behave({ takesPictures: false });
    await browser.post("/api/ai/providers/antigravity/refresh", { area: "notes" }).expect(200);
    const chat = await newChat(browser);
    await ask(chat, "say: Before");
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
    const add = () => asToken(createHttpAgent().post(`/api/ai/chats/${chat}/pictures?name=a.png`), browser.gm.token)
      .set(browser.headers).set("Content-Type", "image/png").send(png);
    const { body: picture } = await add().expect(201);
    await toOther(chat);
    expect((await add().expect(400)).body.message).toBe("Antigravity takes no pictures.");
    const refused = await send(browser, chat, "say: Look", { pictures: [picture.id] }).expect(400);
    expect(refused.body.message).toBe("Antigravity takes no pictures.");
    // Nothing of the switch happened with it.
    expect(await readChat(browser, chat)).toMatchObject({ providerId: "claude", next: { providerId: "antigravity" } });
    await toClaude(chat);
    await ask(chat, "say: Look", { pictures: [picture.id] });
    expect((await desk.scripted.log("prompt")).at(-1)!.pictures).toHaveLength(1);
  });
});

describe("Codex", () => {
  beforeEach(async () => {
    vi.stubEnv("AI_CODEX_COMMAND", desk.antigravity.command);
    await desk.antigravity.behave({ modes: ["read-only", "workspace-write", "agent", "agent-full-access"], quitsWhenRefused: true });
  });
  const callStates = (chat: AiChat) => lastAnswer(chat).parts.flatMap(part => (part.type === "tool" ? [part.call.state] : []));
  const codex = (chatId: string) => choose(chatId, "codex", { modelId: "large", options: {} }).expect(204);

  test("edits by itself in its own mode, and is put into its asking one for a read-only message", async () => {
    const chat = await newChat(browser);
    await codex(chat);
    await ask(chat, "change: Towns/Saltmere.md | more");
    expect(await fs.readFile(path.join(desk.vault, "Towns/Saltmere.md"), "utf8")).toBe("# Saltmere\nmore\n");
    await ask(chat, "say: only look", { readOnly: true });
    expect((await desk.antigravity.log("prompt")).map(({ mode }) => mode)).toEqual(["agent", "read-only"]);
  });

  test("that breaks off when an edit is refused says so, and goes on with the next message", async () => {
    const chat = await newChat(browser);
    await codex(chat);
    const shown = await ask(chat, "change: Towns/Saltmere.md | more", { readOnly: true });
    expect(lastAnswer(shown)).toMatchObject({ state: "done", notice: { tone: "info", title: "The agent broke off" } });
    expect(callStates(shown)).toEqual(["failed"]);
    expect(await fs.readFile(path.join(desk.vault, "Towns/Saltmere.md"), "utf8")).toBe("# Saltmere\n");
    expect(textOf(lastAnswer(await ask(chat, "say: still here")))).toBe("still here");
    expect(await desk.antigravity.log("new")).toHaveLength(1);
  });

  test("that breaks off when the GM says no leaves that call failed, and what it did before done", async () => {
    const chat = await newChat(browser);
    await codex(chat);
    await send(browser, chat, "run: ls\nask: rm -rf").expect(204);
    const { approvals: [approval] } = await waitForChat(browser, chat, ({ approvals }) => approvals.length > 0);
    await browser.post(`/api/ai/chats/${chat}/approvals/${approval!.id}`, { choiceId: "no" }).expect(204);
    const shown = await waitForChat(browser, chat, isOver);
    expect(lastAnswer(shown).notice?.title).toBe("The agent broke off");
    expect(callStates(shown)).toEqual(["done", "failed"]);
    expect(callStates(await readChat(browser, chat))).toEqual(["done", "failed"]);
  });

  test("stopped by the GM is still a stop", async () => {
    const chat = await newChat(browser);
    await codex(chat);
    await send(browser, chat, "say: one\nhang").expect(204);
    await waitForChat(browser, chat, ({ messages }) => textOf(lastAnswer({ messages } as AiChat)) === "one");
    await browser.post(`/api/ai/chats/${chat}/stop`, { answerId: lastAnswer(await readChat(browser, chat)).id }).expect(204);
    const answer = lastAnswer(await waitForChat(browser, chat, isOver));
    expect(answer.state).toBe("stopped");
    expect(answer.notice).toBeUndefined();
  });
});

describe("two programs at once", () => {
  /** An answer under way in each. */
  async function bothRunning() {
    const first = await newChat(browser);
    await send(browser, first, "say: one\nhang").expect(204);
    const second = await newChat(browser);
    await toOther(second);
    await send(browser, second, "say: two\nhang").expect(204);
    await waitForChat(browser, first, chat => textOf(lastAnswer(chat)) === "one");
    await waitForChat(browser, second, chat => textOf(lastAnswer(chat)) === "two");
    return { first, second };
  }
  const pids = async () => [...await desk.scripted.log("start"), ...await desk.antigravity.log("start")].map(({ pid }) => pid);
  /** How many programs were started, once none of them runs any more. */
  const allEnded = async () => {
    const started = await pids();
    await vi.waitFor(() => expect(started.filter(isAlive)).toEqual([]), 6000);
    return started.length;
  };

  test("Lock now ends the answers of both, and switch-off both programs", async () => {
    const { first, second } = await bothRunning();
    await browser.post("/api/ai/lock").expect(200);
    const again = await openAiBrowser(browser.gm);
    for (const chat of [first, second]) expect(lastAnswer(await waitForChat(again, chat, isOver)).state).toBe("stopped");
    await asToken(createHttpAgent().patch("/api/users/me/preferences"), browser.gm.token).send({ ai: { enabled: false } }).expect(200);
    expect(await allEnded()).toBe(2);
  });

  test("switch-off with both answering leaves neither program", async () => {
    await bothRunning();
    await asToken(createHttpAgent().patch("/api/users/me/preferences"), browser.gm.token).send({ ai: { enabled: false } }).expect(200);
    expect(await allEnded()).toBe(2);
  });

  test("an idle time ends both", async () => {
    agentTimings.idleMs = 100;
    const first = await newChat(browser);
    await ask(first, "say: one");
    const second = await newChat(browser);
    await toOther(second);
    await ask(second, "say: two");
    expect(await allEnded()).toBe(2);
  });

  test("the notes are held until the answers of both are over", async () => {
    vi.stubEnv("NOTES_BACKUP_DIR", path.join(desk.vault, "..", "backups"));
    vi.stubEnv("NOTES_MOVE_WITH", "app");
    await fs.mkdir(process.env.NOTES_BACKUP_DIR!);
    const { body: tree } = await browser.get("/api/notes/operations").expect(200);
    const blockers = async () => JSON.stringify((await browser.post("/api/notes/operations/preview", {
      vaultId: tree.vaultId, kind: "move", source: "Towns/Saltmere.md", destination: "Towns/Brinehaven.md",
    }).expect(200)).body.blockers);
    const { first, second } = await bothRunning();
    for (const chat of [first, second]) {
      expect(await blockers()).toContain("Stop the answer first");
      await browser.post(`/api/ai/chats/${chat}/stop`, { answerId: lastAnswer(await readChat(browser, chat)).id }).expect(204);
      await waitForChat(browser, chat, isOver);
    }
    await vi.waitFor(async () => expect(await blockers()).toBe("[]"));
  });
});

describe("the agent of a new chat", () => {
  test("is the one used last, by a message or a pick, and not one that lost its program", async () => {
    expect((await providers()).newChatProviderId).toBe("claude");
    const chat = await newChat(browser);
    await toOther(chat);
    // A pick for a new chat counts.
    expect((await providers()).newChatProviderId).toBe("antigravity");
    await browser.post("/api/ai/chats", { area: "notes" }).expect(201).expect(({ body }) => expect(body.chat.providerId).toBe("antigravity"));
    await asToken(createHttpAgent().put("/api/ai/choice"), browser.gm.token).set(browser.headers).send({ providerId: "claude", ...SMALL }).expect(204);
    expect((await providers()).newChatProviderId).toBe("claude");
    // So does a message.
    await ask(chat, "say: Hello");
    expect((await providers()).newChatProviderId).toBe("antigravity");
    vi.stubEnv("AI_ANTIGRAVITY_COMMAND", "");
    expect((await providers()).newChatProviderId).toBe("claude");
  });

  test("a player cannot set it, and a chat stored before it works", async () => {
    const player = await createPlayer();
    await asToken(createHttpAgent().patch("/api/users/me/preferences"), player.token).send({ ai: { provider: "antigravity" } }).expect(400);
    await asToken(createHttpAgent().patch("/api/users/me/preferences"), browser.gm.token).send({ ai: { provider: "antigravity" } }).expect(400);
    const chat = await newChat(browser);
    await corePool.execute("UPDATE core.agent_chats SET details = NULL WHERE id = ?", [chat]);
    const shown = await ask(chat, "say: Old");
    expect(textOf(lastAnswer(shown))).toBe("Old");
    expect(shown.next).toBeUndefined();
  });
});

describe("the agent that a prompt or profile names", () => {
  const note = async (folder: "Prompts" | "Profiles", name: string, content: string) => {
    const file = path.join(desk.vault, "Agent Client", folder, `${name}.md`);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, content);
  };
  const profile = "Agent Client/Profiles/Other.md";

  test.each(["antigravity", "Antigravity", "ANTIGRAVITY-CLI"])("as %s starts the chat there, with the model looked up there, and keeps the agent used last", async spec => {
    await note("Profiles", "Other", `---\nagent: ${spec}\nmodel: small\n---\nBe brief.`);
    await browser.post("/api/ai/providers/antigravity/refresh", { area: "notes" }).expect(200);
    const chat = await newChat(browser);
    const shown = await ask(chat, "say: Hello", { profile });
    expect(shown.providerId).toBe("antigravity");
    expect(marks(shown)).toEqual([]);
    expect((await desk.antigravity.log("prompt"))[0]).toMatchObject({ model: "small" });
    expect(await desk.scripted.log("start")).toEqual([]);
    expect((await providers()).newChatProviderId).toBe("claude");
    // The next message stays with it, and says no more of what the GM uses. That is stored with the chat.
    await ask(chat, "say: More");
    expect(await desk.antigravity.log("prompt")).toHaveLength(2);
    expect((await providers()).newChatProviderId).toBe("claude");
    await vi.waitFor(async () => expect((await row(chat)).details).toMatchObject({ isAgentNamed: true }));
    // A model picked in it is the GM's own choice.
    await choose(chat, "antigravity").expect(204);
    await ask(chat, "say: Mine");
    expect((await providers()).newChatProviderId).toBe("antigravity");
  });

  test("has its commands go before the prompts of their names, and no other agent's", async () => {
    await note("Profiles", "Other", "---\nagent: antigravity\n---\nBe brief.");
    await note("Prompts", "Review", "say: from the vault");
    // Antigravity has told its commands, Claude none yet.
    const known = await newChat(browser);
    await toOther(known);
    await ask(known, "say: Hello");
    await vi.waitFor(async () => expect((await providers()).providers.map(({ commands }) => commands.length > 0)).toEqual([false, true, false]));
    await asToken(createHttpAgent().put("/api/ai/choice"), browser.gm.token).set(browser.headers).send({ providerId: "claude", ...SMALL }).expect(204);
    await ask(await newChat(browser), "/review the duke", { profile });
    expect((await textsOf(desk.antigravity)).at(-1)![0]).toBe("/review the duke");

    // The other way round: the command of the usual agent does not stand in for the prompt.
    await note("Profiles", "Other", "---\nagent: claude\n---\nBe brief.");
    await asToken(createHttpAgent().put("/api/ai/choice"), browser.gm.token).set(browser.headers).send({ providerId: "antigravity", ...SMALL }).expect(204);
    await ask(await newChat(browser), "/review the duke", { profile });
    expect((await textsOf(desk.scripted)).at(-1)![0]).toBe("say: from the vault\n\nthe duke");
  });

  test("whose models are not known yet gets the model in its first session", async () => {
    await note("Profiles", "Other", "---\nagent: antigravity\nmodel: small\n---\nBe brief.");
    const chat = await newChat(browser);
    await ask(chat, "say: Hello", { profile });
    expect((await desk.antigravity.log("prompt"))[0]).toMatchObject({ model: "small" });
    expect((await desk.antigravity.log("new"))[0]!.params.systemPrompt?.content.map(({ text }) => text)).toContain("Be brief.");
  });

  test.each([
    ["nobody", "is not known"],
    ["codex", "is not set up"],
    ["antigravity", "is not set up"],
  ])("%s that cannot answer leaves it to the usual one, says so, and drops its model", async (spec, why) => {
    if (spec === "antigravity") vi.stubEnv("AI_ANTIGRAVITY_COMMAND", "");
    await note("Profiles", "Other", `---\nagent: ${spec}\nmodel: small\n---\nBe brief.`);
    const chat = await newChat(browser);
    const shown = await ask(chat, "say: Hello", { profile });
    expect(shown.providerId).toBe("claude");
    expect(lastAnswer(shown).notice?.message).toBe(`The agent “${spec}” that the profile “Other” names ${why}, so Claude answered.`);
    expect((await desk.scripted.log("prompt"))[0]).toMatchObject({ model: "large" });
  });

  test("of a prompt goes before the profile's, and a model picked by hand before both", async () => {
    await note("Profiles", "Other", "---\nagent: claude\n---\nBe brief.");
    await note("Prompts", "Ask it", "---\nagent: antigravity\n---\nsay: from the prompt");
    const chat = await newChat(browser);
    expect((await ask(chat, "/ask-it", { profile })).providerId).toBe("antigravity");

    const picked = await newChat(browser);
    await choose(picked, "claude").expect(204);
    const shown = await ask(picked, "/ask-it", { profile, modelByHand: true });
    expect(shown.providerId).toBe("claude");
    expect(lastAnswer(shown).notice).toBeUndefined();
    // A switch that waits is a pick by hand too.
    const waiting = await newChat(browser);
    await toClaude(waiting);
    await note("Profiles", "There", "---\nagent: claude\n---\n");
    await toOther(waiting);
    expect((await ask(waiting, "say: Hi", { profile: "Agent Client/Profiles/There.md" })).providerId).toBe("antigravity");
  });

  test("counts for the first message only", async () => {
    await note("Prompts", "Ask it", "---\nagent: antigravity\n---\nsay: from the prompt");
    const chat = await newChat(browser);
    await ask(chat, "say: First");
    expect((await ask(chat, "/ask-it")).providerId).toBe("claude");
    expect(await desk.antigravity.log("start")).toEqual([]);
  });
});
