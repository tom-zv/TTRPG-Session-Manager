import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { AiSocketEvents } from "shared/sockets/ai/types.js";
import { agentTimings } from "src/ai/providers.js";
import { corePool } from "src/db.js";
import {
  closeAiSockets, connectAi, isOver, lastAnswer, newChat, openAiBrowser, readChat, send, setUpAiDesk, textOf, waitForChat, watch,
  type AiBrowser, type AiDesk,
} from "../../support/aiChat.js";
import { createPlayer, factoryPassword } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";
import { emitWithAck, startSocketServer } from "../../support/socket.js";

let agent: ReturnType<typeof createHttpAgent>;
let url: string;
let desk: AiDesk;
const timings = { ...agentTimings };
beforeEach(async () => {
  agent = createHttpAgent();
  desk = await setUpAiDesk();
  ({ url } = await startSocketServer());
});
afterEach(async () => {
  closeAiSockets();
  await desk.clear();
  Object.assign(agentTimings, timings);
});

const wait = (ms: number) => new Promise(resolve => { setTimeout(resolve, ms); });
const isAsking = (chat: { state: string }) => chat.state === "asking";
const hasText = (text: string) => (chat: Parameters<typeof lastAnswer>[0]) => textOf(lastAnswer(chat)).includes(text);

describe("who gets in", () => {
  const routes = (chat: string) => [
    ["get", "/api/ai/providers"], ["get", "/api/ai/chats?area=notes"], ["post", "/api/ai/chats"], ["get", `/api/ai/chats/${chat}`],
    ["post", `/api/ai/chats/${chat}/prompts`], ["post", `/api/ai/chats/${chat}/stop`], ["post", `/api/ai/chats/${chat}/approvals/${randomUUID()}`],
  ] as const;

  test("a stranger, a player and a GM without the unlock get nothing", async () => {
    const browser = await openAiBrowser();
    const chat = await newChat(browser);
    const player = await createPlayer();
    for (const [method, route] of routes(chat)) {
      await agent[method](route).expect(401);
      await asToken(agent[method](route), player.token).set(browser.headers).expect(403);
      // The GM's own token without the browser's cookie.
      const { body } = await asToken(agent[method](route), browser.gm.token).set("Origin", browser.headers.Origin).expect(403);
      expect(JSON.stringify(body)).toContain("locked");
    }
    await expect(connectAi(url, player.token, browser.headers)).rejects.toThrow(/GM only/);
    const locked = await connectAi(url, browser.gm.token);
    expect(await emitWithAck(locked, AiSocketEvents.WATCH, { chatId: chat })).toMatchObject({ success: false, aiStep: "locked" });
  });

  test("another GM finds no such chat", async () => {
    const [mine, theirs] = [await openAiBrowser(), await openAiBrowser()];
    const chat = await newChat(mine);
    await send(mine, chat, "say: secret").expect(204);
    await waitForChat(mine, chat, isOver);
    for (const [method, route] of routes(chat).slice(3)) {
      await (method === "get" ? theirs.get(route) : theirs.post(route, { id: randomUUID(), text: "x", answerId: randomUUID(), choiceId: "once" })).expect(404);
    }
    await expect(watch(url, theirs, chat)).rejects.toThrow("Chat not found");
    expect((await theirs.get("/api/ai/chats?area=notes").expect(200)).body).toEqual({ chats: [] });
    expect((await mine.get("/api/ai/chats?area=notes").expect(200)).body.chats).toMatchObject([{ id: chat, title: "say: secret" }]);
  });
});

describe("what a locked browser hears", () => {
  /** A second session of the same GM, whose turns go on. */
  async function twoBrowsers() {
    const mine = await openAiBrowser();
    const { body } = await agent.post("/api/auth/login").send({ username: mine.gm.user.username, password: factoryPassword }).expect(200);
    return { mine, other: await openAiBrowser(mine.gm, body.session.token as string) };
  }

  const ends: [string, (browser: AiBrowser) => Promise<unknown>][] = [
    ["Lock now", ({ post }) => post("/api/ai/lock").expect(200)],
    ["signing out", ({ post }) => post("/api/auth/logout").expect(205)],
    ["a password change", ({ gm }) => asToken(agent.put("/api/auth/password"), gm.token).send({ currentPassword: factoryPassword, newPassword: "another-sign-in" }).expect(204)],
    ["the switch", ({ gm }) => asToken(agent.patch("/api/users/me/preferences"), gm.token).send({ ai: { enabled: false } }).expect(200)],
  ];
  test.each(ends)("nothing after %s, and the answer it started stops", async (_name, end) => {
    const browser = await openAiBrowser();
    const chat = await newChat(browser);
    const watcher = await watch(url, browser, chat);
    await send(browser, chat, Array.from({ length: 200 }, (_, i) => `say: ${i}\nwait: 10`).join("\n")).expect(204);
    await vi.waitFor(() => expect(watcher.heard.length).toBeGreaterThan(5));
    await end(browser);
    const heard = watcher.heard.length;
    await wait(300);
    expect(watcher.heard.length).toBe(heard);
    await vi.waitFor(async () => {
      const [rows] = await corePool.query("SELECT content FROM core.agent_messages WHERE role = 'answer'");
      expect(JSON.stringify(rows)).toContain("stopped");
    });
  });

  test.each(ends.slice(0, 2))("nothing after %s of an answer that another browser started, which goes on", async (_name, end) => {
    const { mine, other } = await twoBrowsers();
    const chat = await newChat(other);
    const watcher = await watch(url, mine, chat);
    await send(other, chat, `${Array.from({ length: 60 }, (_, i) => `say: ${i}\nwait: 10`).join("\n")}\nsay: finished`).expect(204);
    await vi.waitFor(() => expect(watcher.heard.length).toBeGreaterThan(5));
    await end(mine);
    const heard = watcher.heard.length;
    expect(textOf(lastAnswer(await waitForChat(other, chat, isOver)))).toContain("finished");
    expect(watcher.heard.length).toBe(heard);
  });

  test("the lock of one browser stops only its own answer", async () => {
    const { mine, other } = await twoBrowsers();
    const [first, second] = [await newChat(mine), await newChat(other)];
    await send(mine, first, "hang").expect(204);
    await send(other, second, "say: one\nwait: 600\nsay: two").expect(204);
    await mine.post("/api/ai/lock").expect(200);
    const chat = await waitForChat(other, second, isOver);
    expect(textOf(lastAnswer(chat))).toBe("one two");
    expect(lastAnswer(await waitForChat(other, first, isOver)).state).toBe("stopped");
  });

  test("nothing once the 12 hours are over, and the answer goes on to its end", async () => {
    const browser = await openAiBrowser();
    const chat = await newChat(browser);
    // The column has whole seconds, and rounds.
    const until = Math.ceil(Date.now() / 1000) * 1000 + 1000;
    await corePool.execute("UPDATE core.ai_unlocks SET unlocked_until = ?", [new Date(until)]);
    const watcher = await watch(url, browser, chat);
    await send(browser, chat, `${Array.from({ length: 30 }, (_, i) => `say: ${i}\nwait: 100`).join("\n")}\nsay: finished`).expect(204);
    await vi.waitFor(() => expect(watcher.heard.length).toBeGreaterThan(3));
    await wait(until + 300 - Date.now());
    const heard = watcher.heard.length;
    await vi.waitFor(async () => {
      const [rows] = await corePool.query("SELECT content FROM core.agent_messages WHERE role = 'answer'");
      expect(JSON.stringify(rows)).toMatch(/finished/);
    }, 8000);
    expect(watcher.heard.length).toBe(heard);
  });
});

describe("an answer", () => {
  test("is complete and told once, to two browsers and to one that comes back in the middle", async () => {
    await desk.scripted.behave({ wordMs: 8 });
    const browser = await openAiBrowser();
    const chat = await newChat(browser);
    const [first, second] = [await watch(url, browser, chat), await watch(url, browser, chat)];
    await send(browser, chat, "Who rules the harbour?", { activeNote: { path: "Towns/Saltmere.md" } }).expect(204);
    // Starting the scripted process can take longer than receiving the next twenty words.
    await waitForChat(browser, chat, hasText("## What I found"));
    await vi.waitFor(() => {
      expect(first.heard.length).toBeGreaterThan(20);
      expect(textOf(lastAnswer(second.chat))).toContain("## What I found");
    });
    expect(lastAnswer(second.chat).state).toBe("running");
    second.socket.disconnect();
    const back = await watch(url, browser, chat);
    await waitForChat(browser, chat, isOver);
    const stored = await readChat(browser, chat);
    expect(textOf(lastAnswer(stored))).toMatch(/^## What I found[\s\S]*written down about them yet\.$/);
    expect(textOf(lastAnswer(stored)).match(/Lantern Watch/g)).toHaveLength(1);
    await vi.waitFor(() => { expect(first.chat).toEqual(stored); expect(back.chat).toEqual(stored); });
    expect(back.heard.length).toBeLessThan(first.heard.length);
    expect(stored).toMatchObject({ title: "Who rules the harbour?", state: "idle", model: { name: "Scripted Large", effort: "High" }, usage: { size: 200_000 } });
    expect((await desk.scripted.log("prompt"))[0]?.texts).toEqual(["Who rules the harbour?", expect.stringContaining("Towns/Saltmere.md")]);
    // The database holds the same as the memory.
    const [rows] = await corePool.query("SELECT content FROM core.agent_messages WHERE chat_id = ? ORDER BY position", [chat]);
    expect((rows as { content: object }[])[1]?.content).toMatchObject({ state: "done", parts: lastAnswer(stored).parts });
  });

  test("runs once for a prompt that arrives twice, and another prompt meanwhile is refused", async () => {
    const browser = await openAiBrowser();
    const [chat, elsewhere] = [await newChat(browser), await newChat(browser)];
    const id = randomUUID();
    await Promise.all([send(browser, chat, "wait: 200\nsay: once", { id }).expect(204), send(browser, chat, "wait: 200\nsay: once", { id }).expect(204)]);
    await send(browser, chat, "say: other").expect(409);
    await waitForChat(browser, chat, isOver);
    await send(browser, chat, "wait: 200\nsay: once", { id }).expect(204);
    await send(browser, elsewhere, "say: again", { id }).expect(409);
    expect((await readChat(browser, chat)).messages).toHaveLength(2);
    expect(await desk.scripted.log("prompt")).toHaveLength(1);
    await send(browser, elsewhere, "say: fine").expect(204);
    await waitForChat(browser, elsewhere, isOver);
  });

  test("refuses what is no prompt", async () => {
    const browser = await openAiBrowser();
    const chat = await newChat(browser);
    await send(browser, chat, "  ").expect(400);
    await send(browser, chat, "x", { id: "1" }).expect(400);
    await send(browser, chat, "x", { activeNote: { path: "../secret.md" } }).expect(400);
    await browser.post("/api/ai/chats", { area: "elsewhere" }).expect(400);
    expect((await readChat(browser, chat)).messages).toEqual([]);
    await send(browser, chat, "é".repeat(50_000)).expect(204);
  });

  test("stops during its text, a tool call and a question, and the chat goes on", async () => {
    await desk.scripted.behave({ runMs: 60_000 });
    const browser = await openAiBrowser();
    const chat = await newChat(browser);
    for (const [text, isThere] of [
      ["say: some words\nhang", hasText("some words")],
      ["run: sleep", (now: Parameters<typeof isOver>[0]) => lastAnswer(now).parts.some(({ type }) => type === "tool")],
      ["ask: rm x", isAsking],
    ] as const) {
      await send(browser, chat, text).expect(204);
      const { id } = lastAnswer(await waitForChat(browser, chat, isThere));
      await browser.post(`/api/ai/chats/${chat}/stop`, { answerId: id }).expect(204);
      const stopped = await waitForChat(browser, chat, isOver);
      expect(stopped).toMatchObject({ state: "idle", approvals: [] });
      expect(lastAnswer(stopped).state).toBe("stopped");
      expect(JSON.stringify(lastAnswer(stopped))).not.toMatch(/"(waiting|running)"/);
      // A late stop does not reach the next answer.
      await browser.post(`/api/ai/chats/${chat}/stop`, { answerId: id }).expect(204);
    }
    await send(browser, chat, "say: still here").expect(204);
    expect(textOf(lastAnswer(await waitForChat(browser, chat, isOver)))).toBe("still here");
    expect(await desk.scripted.log("start")).toHaveLength(1);
  });

  test("asks once: the second answer to a question is refused", async () => {
    const browser = await openAiBrowser();
    const chat = await newChat(browser);
    await send(browser, chat, "ask: rm x").expect(204);
    const { approvals: [approval] } = await waitForChat(browser, chat, isAsking);
    expect(approval).toMatchObject({ kind: "run", command: "rm x", choices: [{ kind: "always" }, { kind: "once" }, { kind: "no" }] });
    const route = `/api/ai/chats/${chat}/approvals/${approval!.id}`;
    const answers = await Promise.all([browser.post(route, { choiceId: "once" }), browser.post(route, { choiceId: "no" })]);
    expect(answers.map(({ status }) => status).sort()).toEqual([204, 409]);
    await waitForChat(browser, chat, isOver);
    expect(await desk.scripted.log("answered")).toHaveLength(1);
  });
});
