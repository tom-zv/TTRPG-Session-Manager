import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { AiSocketEvents } from "shared/sockets/ai/types.js";
import { corePool } from "src/db.js";
import {
  closeAiSockets, connectAi, isOver, lastAnswer, newChat, openAiBrowser, readChat, send, setUpAiDesk, textOf, waitForChat, watch, watchChats,
  type AiBrowser, type AiDesk,
} from "../../support/aiChat.js";
import { createPlayer, factoryPassword } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";
import { emitWithAck, startSocketServer } from "../../support/socket.js";

let agent: ReturnType<typeof createHttpAgent>;
let url: string;
let desk: AiDesk;
beforeEach(async () => {
  agent = createHttpAgent();
  desk = await setUpAiDesk();
  ({ url } = await startSocketServer());
});
afterEach(async () => {
  closeAiSockets();
  await desk.clear();
});

const wait = (ms: number) => new Promise(resolve => { setTimeout(resolve, ms); });
const slowly = (word: string, count: number) => Array.from({ length: count }, (_, i) => `say: ${word}${i}\nwait: 15`).join("\n");
const rename = (browser: AiBrowser, chatId: string, title: string) =>
  asToken(agent.patch(`/api/ai/chats/${chatId}`), browser.gm.token).set(browser.headers).send({ title });
const remove = (browser: AiBrowser, chatId: string) => asToken(agent.delete(`/api/ai/chats/${chatId}`), browser.gm.token).set(browser.headers);
const rows = async (table: string): Promise<number> => {
  const [[row]] = await corePool.query<never[]>(`SELECT COUNT(*) AS n FROM core.${table}`) as unknown as [[{ n: number }]];
  return Number(row!.n);
};

describe("several chats", () => {
  test("two answer at once: a browser gets the words of the shown one and the state of both, and changing over loses nothing", async () => {
    const browser = await openAiBrowser();
    const [first, second] = [await newChat(browser), await newChat(browser)];
    const feed = await watchChats(url, browser);
    const shown = await watch(url, browser, first);
    await send(browser, first, slowly("a", 40)).expect(204);
    await send(browser, second, slowly("b", 40)).expect(204);
    await vi.waitFor(() => expect([feed.chats.get(first)?.state, feed.chats.get(second)?.state]).toEqual(["working", "working"]));
    await vi.waitFor(() => expect(shown.heard.length).toBeGreaterThan(5));
    expect(new Set(shown.heard.map(update => update.chatId))).toEqual(new Set([first]));

    // In the middle of both, the other one is shown: its snapshot and what follows fit.
    const answer = await emitWithAck(shown.socket, AiSocketEvents.WATCH, { chatId: second }) as { success: true };
    expect(answer.success).toBe(true);
    const other = await watch(url, browser, second);
    await waitForChat(browser, second, isOver);
    await waitForChat(browser, first, isOver);
    const words = Array.from({ length: 40 }, (_, i) => `b${i}`).join(" ");
    await vi.waitFor(() => expect(textOf(lastAnswer(other.chat))).toBe(words));
    await vi.waitFor(() => expect([feed.chats.get(first)?.state, feed.chats.get(second)?.state]).toEqual(["idle", "idle"]));
    expect(feed.chats.get(second)?.title).toBe("say: b0");
  });

  test("a name given by hand is heard and is not replaced by the first message", async () => {
    const browser = await openAiBrowser();
    const chat = await newChat(browser);
    const feed = await watchChats(url, browser);
    await rename(browser, chat, "  The   harbour  ").expect(204);
    await vi.waitFor(() => expect(feed.chats.get(chat)?.title).toBe("The harbour"));
    // Named and still empty, it is listed.
    expect((await browser.get("/api/ai/chats?area=notes").expect(200)).body.chats).toMatchObject([{ id: chat, title: "The harbour" }]);
    await send(browser, chat, "say: hello").expect(204);
    await waitForChat(browser, chat, isOver);
    expect((await readChat(browser, chat)).title).toBe("The harbour");
    await rename(browser, chat, "").expect(400);
    await rename(browser, chat, "x".repeat(121)).expect(400);
  });

  test("delete is refused during an answer; afterwards nothing is left, a second browser hears it, and a late reply brings nothing back", async () => {
    const browser = await openAiBrowser();
    const chat = await newChat(browser);
    const feed = await watchChats(url, browser);
    await send(browser, chat, "edit: Towns/Saltmere.md | A bell.\nhang").expect(204);
    await waitForChat(browser, chat, ({ messages }) => messages.length === 2 && lastAnswer({ messages } as never).parts.length > 0);
    const { body } = await remove(browser, chat).expect(409);
    expect(body.message).toBe("Stop the answer first");
    await browser.post(`/api/ai/chats/${chat}/stop`, { answerId: lastAnswer(await readChat(browser, chat)).id }).expect(204);
    await waitForChat(browser, chat, isOver);
    await vi.waitFor(async () => expect(await rows("agent_changes")).toBe(1));

    await remove(browser, chat).expect(204);
    await vi.waitFor(() => expect(feed.gone).toEqual([chat]));
    for (const table of ["agent_chats", "agent_messages", "agent_changes"]) expect(await rows(table)).toBe(0);
    await browser.get(`/api/ai/chats/${chat}`).expect(404);
    await remove(browser, chat).expect(404);
    await send(browser, chat, "say: again").expect(404);
  });

  test("a chat that never got a message is removed after a month, also from memory, and its tabs hear it", async () => {
    const browser = await openAiBrowser();
    const chat = await newChat(browser);
    const feed = await watchChats(url, browser);
    await corePool.query("UPDATE core.agent_chats SET created_at = NOW() - INTERVAL 31 DAY WHERE id = ?", [chat]);
    await newChat(browser);
    await vi.waitFor(() => expect(feed.gone).toEqual([chat]));
    await send(browser, chat, "say: hello").expect(404);
    expect(await rows("agent_chats")).toBe(1);
  });

  test("a chat deleted while the agent still works for it stays gone", async () => {
    const browser = await openAiBrowser();
    const chat = await newChat(browser);
    const other = await newChat(browser);
    const feed = await watchChats(url, browser);
    // The program also answers another chat, so it is left running after the stop of this one.
    await send(browser, other, "hang").expect(204);
    await send(browser, chat, "late: 700\nedit: Towns/Saltmere.md | Late.").expect(204);
    await waitForChat(browser, chat, ({ state }) => state === "working");
    await browser.post(`/api/ai/chats/${chat}/stop`, { answerId: lastAnswer(await readChat(browser, chat)).id }).expect(204);
    await waitForChat(browser, chat, isOver);
    await remove(browser, chat).expect(204);
    const heard = feed.heard.length;
    await wait(1200);
    expect(feed.heard.slice(heard).filter(({ id }) => id === chat)).toEqual([]);
    expect(await rows("agent_chats")).toBe(1);
    expect(await rows("agent_messages")).toBe(2);
    expect(await rows("agent_changes")).toBe(0);
  });
});

describe("who hears of the chats", () => {
  test("no player, no other GM and no browser without the unlock", async () => {
    const mine = await openAiBrowser();
    const theirs = await openAiBrowser();
    const player = await createPlayer();
    await expect(connectAi(url, player.token, mine.headers)).rejects.toThrow(/GM only/);
    const locked = await connectAi(url, mine.gm.token);
    const told: unknown[] = [];
    locked.on(AiSocketEvents.CHAT_STATE, status => { told.push(status); });
    expect(await emitWithAck(locked, AiSocketEvents.WATCH_CHATS, { area: "notes" })).toMatchObject({ success: false, aiStep: "locked" });
    const other = await watchChats(url, theirs);
    const chat = await newChat(mine);
    await rename(mine, chat, "Secret harbour").expect(204);
    await send(mine, chat, "say: hello").expect(204);
    await waitForChat(mine, chat, isOver);
    await wait(100);
    expect(told).toEqual([]);
    expect(other.heard).toEqual([]);
    expect([...other.chats.keys()]).toEqual([]);
    // Nor by changing the other GM's chat.
    await rename(theirs, chat, "Mine now").expect(404);
    await remove(theirs, chat).expect(404);
  });

  const ends: [string, (browser: AiBrowser) => Promise<unknown>][] = [
    ["Lock now", ({ post }) => post("/api/ai/lock").expect(200)],
    ["signing out", ({ post }) => post("/api/auth/logout").expect(205)],
    ["the switch", ({ gm }) => asToken(agent.patch("/api/users/me/preferences"), gm.token).send({ ai: { enabled: false } }).expect(200)],
  ];
  test.each(ends)("nothing of any chat after %s, also of one that another browser started", async (_name, end) => {
    const mine = await openAiBrowser();
    const { body } = await agent.post("/api/auth/login").send({ username: mine.gm.user.username, password: factoryPassword }).expect(200);
    const second = await openAiBrowser(mine.gm, body.session.token as string);
    const chat = await newChat(mine);
    const feed = await watchChats(url, mine);
    await end(mine);
    const heard = feed.heard.length;
    // The second browser is not locked by the first one's end, except by the switch.
    const state = await second.post(`/api/ai/chats/${chat}/prompts`, { id: randomUUID(), text: "say: after" });
    if (state.status === 204) await waitForChat(second, chat, isOver);
    await wait(100);
    expect(feed.heard.length).toBe(heard);
  });
});
