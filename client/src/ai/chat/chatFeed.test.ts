import type { Socket } from "socket.io-client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { AiChat, AiChatUpdate, AiNumberedUpdate } from "shared/domain/ai/chat.js";
import { AiSocketEvents } from "shared/sockets/ai/types.js";
import { FakeSocket } from "src/test/fakes/socket.js";
import { createChatFeed, type ChatFeed } from "./chatFeed.js";

const chat = (text = ""): AiChat => ({
  id: "c", title: "Harbour", providerId: "claude", updatedAt: "2026-12-25T10:00:00.000Z", state: "working", approvals: [], model: null, choice: null, usage: null,
  messages: [{ id: "u", role: "user", text: "Hi" }, { id: "a", role: "answer", state: "running", parts: text ? [{ type: "text", text }] : [] }],
});
const update = (number: number, text: string, run = "one"): AiNumberedUpdate => ({ chatId: "c", run, number, update: { type: "text", text } });

let socket: FakeSocket;
let feed: ChatFeed;
const events = { onUpdate: vi.fn<(update: AiChatUpdate) => void>(), onSnapshot: vi.fn(), onGone: vi.fn(), onRefused: vi.fn() };
beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
  socket = new FakeSocket("/ai");
});
afterEach(() => {
  feed.end();
  vi.useRealTimers();
});
const start = () => { feed = createChatFeed(socket as unknown as Socket, "c", events); };
const settle = () => vi.advanceTimersByTimeAsync(0);
const answer = async (response: unknown) => { socket.ack(AiSocketEvents.WATCH, response); await settle(); };
const push = (value: AiNumberedUpdate) => socket.serverEmit(AiSocketEvents.UPDATE, value);
const text = () => {
  const last = feed.getState().chat?.messages.at(-1);
  return last?.role === "answer" ? last.parts.map(part => (part.type === "text" ? part.text : "")).join("") : null;
};
const watches = () => socket.emitted.filter(({ event }) => event === AiSocketEvents.WATCH).length;

describe("the feed of a chat", () => {
  test("goes on from the snapshot, whichever of the updates around it come first", async () => {
    start();
    push(update(4, "again"));
    push(update(5, " two"));
    await answer({ success: true, snapshot: { run: "one", number: 4, chat: chat("one") } });
    push(update(6, " three"));
    push(update(6, " three"));
    expect(text()).toBe("one two three");
    expect(events.onUpdate).toHaveBeenCalledTimes(2);
  });

  test("takes a new snapshot after a gap and after a restart of the server", async () => {
    start();
    await answer({ success: true, snapshot: { run: "one", number: 1, chat: chat("a") } });
    push(update(3, "lost"));
    expect(watches()).toBe(2);
    await answer({ success: true, snapshot: { run: "one", number: 3, chat: chat("a b lost") } });
    push(update(1, "x", "two"));
    expect(watches()).toBe(3);
    await answer({ success: true, snapshot: { run: "two", number: 1, chat: chat("all of it") } });
    expect(text()).toBe("all of it");
  });

  test("says that the connection is lost only when it stays so, and asks again once it is back", async () => {
    start();
    await answer({ success: true, snapshot: { run: "one", number: 1, chat: chat("a") } });
    socket.serverDisconnect("transport close");
    expect(feed.getState().isOffline).toBe(false);
    await vi.advanceTimersByTimeAsync(2000);
    expect(feed.getState()).toMatchObject({ isOffline: true, chat: { id: "c" } });
    socket.serverConnect();
    expect(feed.getState().isOffline).toBe(false);
    expect(watches()).toBe(2);
  });

  test("a chat that is gone, and one it may not watch, are told apart", async () => {
    start();
    await answer({ success: false, error: "AI is locked", aiStep: "locked" });
    expect(events.onRefused).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(3000);
    expect(watches()).toBe(2);
    await answer({ success: false, error: "Chat not found", isGone: true });
    expect(events.onGone).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(watches()).toBe(2);
  });

  test("a WATCH unanswered at the disconnect plus a quick reconnect sends one WATCH, not a second from the old timer", async () => {
    start();
    const connect = vi.spyOn(socket, "connect");
    socket.serverDisconnect("io server disconnect");
    expect(events.onRefused).not.toHaveBeenCalled();
    await answer(null);
    await vi.advanceTimersByTimeAsync(1000);
    socket.serverConnect();
    await answer({ success: true, snapshot: { run: "one", number: 1, chat: chat("fresh") } });
    await vi.advanceTimersByTimeAsync(5000);
    expect(watches()).toBe(2);
    expect(connect).not.toHaveBeenCalled();
    expect(events.onRefused).not.toHaveBeenCalled();
    expect(text()).toBe("fresh");
  });

  test("an answer that comes after the feed has ended tells nothing and asks nothing again", async () => {
    start();
    feed.end();
    await answer({ success: true, snapshot: { run: "one", number: 1, chat: chat("late") } });
    expect(events.onSnapshot).not.toHaveBeenCalled();
    expect(feed.getState().chat).toBeNull();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(watches()).toBe(1);
  });
});
