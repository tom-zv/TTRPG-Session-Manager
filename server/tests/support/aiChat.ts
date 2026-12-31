import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { io, type Socket } from "socket.io-client";
import { vi } from "vitest";
import type { AiPromptDTO } from "shared/DTO/ai/chats.js";
import type { AiAnswer, AiChat, AiChatSnapshot, AiChatStatus, AiNumberedUpdate } from "shared/domain/ai/chat.js";
import { applyAiUpdate } from "shared/domain/ai/chatUpdates.js";
import { AiSocketEvents, type AiChatGone, type AiWatchAck, type AiWatchChatsAck } from "shared/sockets/ai/types.js";
import { closeRuntimes } from "../../src/ai/providers.js";
import { findComparisons, findTurns } from "../../src/api/ai/chats/liveChats.js";
import { backupsSettled } from "../../src/api/notes/vaultBackup/runner.js";
import { corePool } from "../../src/db.js";
import { createAiGm } from "./aiLock.js";
import { asToken, createHttpAgent } from "./http.js";
import { installScriptedAgent, type ScriptedAgent } from "./scriptedAgent.js";
import { emitWithAck, waitForEvent } from "./socket.js";

export const ORIGIN = "http://localhost:5173";

export interface AiDesk {
  vault: string;
  scripted: ScriptedAgent;
  /** The second agent, as Antigravity, with a folder and a log of its own. */
  antigravity: ScriptedAgent;
  /** Ends every turn and program and takes the vault away. */
  clear: () => Promise<void>;
}

/** A vault with one note, and a scripted agent each as Claude and as Antigravity. */
export async function setUpAiDesk(): Promise<AiDesk> {
  const folder = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "ai-desk-")));
  const vault = path.join(folder, "vault");
  await fs.mkdir(path.join(vault, "Towns"), { recursive: true });
  await fs.writeFile(path.join(vault, "Towns/Saltmere.md"), "# Saltmere\n");
  const scripted = await installScriptedAgent(path.join(folder, "agent"));
  vi.stubEnv("AI_CLAUDE_COMMAND", scripted.command);
  const antigravity = await installScriptedAgent(path.join(folder, "antigravity"));
  vi.stubEnv("AI_ANTIGRAVITY_COMMAND", antigravity.command);
  vi.stubEnv("NOTES_VAULT_DIR", vault);
  return {
    vault, scripted, antigravity,
    clear: async () => {
      const turns = findTurns().map(({ turn }) => turn);
      for (const turn of turns) turn.stop();
      await closeRuntimes();
      await Promise.all(turns.map(({ done }) => done));
      await Promise.all(findComparisons().map(({ done }) => done));
      // A turn starts the day's backup and does not wait for it. It reads the environment and writes beside the vault.
      await backupsSettled();
      vi.unstubAllEnvs();
      await fs.rm(folder, { recursive: true, force: true });
    },
  };
}

/** A signed-in browser of a GM with the AI open in it. */
export interface AiBrowser {
  gm: Awaited<ReturnType<typeof createAiGm>>;
  headers: { Cookie: string; Origin: string };
  get: (path: string) => ReturnType<typeof asToken>;
  post: (path: string, body?: object) => ReturnType<typeof asToken>;
}

export async function openAiBrowser(gm?: AiBrowser["gm"], token?: string): Promise<AiBrowser> {
  const owner = gm ?? await createAiGm();
  // Its own cookies.
  const agent = createHttpAgent();
  const session = token ?? owner.token;
  // Two browsers may use one code, so that a test need not wait for the next.
  await corePool.execute("UPDATE core.ai_locks SET last_code_step = 0 WHERE user_id = ?", [owner.user.id]);
  const opened = await asToken(agent.post("/api/ai/unlock"), session).set("Origin", ORIGIN).send({ password: owner.password, code: owner.code() }).expect(200);
  const headers = { Cookie: String(opened.headers["set-cookie"][0]).split(";")[0]!, Origin: ORIGIN };
  return {
    gm: { ...owner, token: session }, headers,
    get: url => asToken(agent.get(url), session).set(headers),
    post: (url, body = {}) => asToken(agent.post(url), session).set(headers).send(body),
  };
}

export async function newChat({ post }: AiBrowser): Promise<string> {
  const { body } = await post("/api/ai/chats", { area: "notes" }).expect(201);
  return (body as AiChatSnapshot).chat.id;
}

export const send = (browser: AiBrowser, chatId: string, text: string, rest: Partial<Omit<AiPromptDTO, "text">> = {}) =>
  browser.post(`/api/ai/chats/${chatId}/prompts`, { id: randomUUID(), text, ...rest });

export const readChat = async (browser: AiBrowser, chatId: string): Promise<AiChat> =>
  ((await browser.get(`/api/ai/chats/${chatId}`).expect(200)).body as AiChatSnapshot).chat;

export const lastAnswer = (chat: AiChat | undefined): AiAnswer => {
  const last = chat?.messages.at(-1);
  if (last?.role !== "answer") throw new Error("The last message is no answer");
  return last;
};
export const textOf = (answer: AiAnswer): string => answer.parts.map(part => (part.type === "text" ? part.text : "")).join("").trim();

/** The chat once `isSo` holds. */
export async function waitForChat(browser: AiBrowser, chatId: string, isSo: (chat: AiChat) => boolean): Promise<AiChat> {
  return vi.waitFor(async () => {
    const chat = await readChat(browser, chatId);
    if (!isSo(chat)) throw new Error(`The chat is ${chat.state}`);
    return chat;
  }, { timeout: 8000, interval: 30 });
}
export const isOver = (chat: AiChat): boolean => chat.messages.at(-1)?.role === "answer" && lastAnswer(chat).state !== "running";

/** What a browser shows of a chat: a snapshot and every update after it. */
export interface AiWatcher {
  socket: Socket;
  chat: AiChat;
  number: number;
  /** Everything that arrived, also what did not fit. */
  heard: AiNumberedUpdate[];
}

const sockets = new Set<Socket>();
export function closeAiSockets(): void {
  for (const socket of sockets) socket.disconnect();
  sockets.clear();
}

export async function connectAi(url: string, token: string, headers: Record<string, string> = {}): Promise<Socket> {
  const socket = io(`${url}/ai`, { auth: { token }, extraHeaders: headers, autoConnect: false, forceNew: true, reconnection: false });
  sockets.add(socket);
  const connected = waitForEvent(socket, "connect");
  socket.connect();
  await connected;
  return socket;
}

export async function watch(url: string, browser: AiBrowser, chatId: string): Promise<AiWatcher> {
  const socket = await connectAi(url, browser.gm.token, browser.headers);
  const heard: AiNumberedUpdate[] = [];
  socket.on(AiSocketEvents.UPDATE, (update: AiNumberedUpdate) => { heard.push(update); });
  const answer = await emitWithAck(socket, AiSocketEvents.WATCH, { chatId }) as AiWatchAck;
  if (!answer.success) throw new Error(answer.error);
  const { snapshot } = answer;
  const watcher: AiWatcher = {
    socket, heard,
    get number() { return snapshot.number + heard.length; },
    get chat() {
      return heard.reduce((chat, update, index) => {
        if (update.run !== snapshot.run || update.number !== snapshot.number + index + 1) throw new Error("An update is missing or was told twice");
        return applyAiUpdate(chat, update.update);
      }, snapshot.chat);
    },
  };
  return watcher;
}

/** What a browser hears of all chats of the Notes area: all of them, then each change. */
export interface AiFeedWatcher {
  socket: Socket;
  /** As the browser would show them. */
  chats: Map<string, AiChatStatus>;
  /** Everything that arrived. */
  heard: AiChatStatus[];
  gone: string[];
}

export async function watchChats(url: string, browser: AiBrowser): Promise<AiFeedWatcher> {
  const socket = await connectAi(url, browser.gm.token, browser.headers);
  const feed: AiFeedWatcher = { socket, chats: new Map(), heard: [], gone: [] };
  socket.on(AiSocketEvents.CHAT_STATE, (status: AiChatStatus) => {
    feed.heard.push(status);
    feed.chats.set(status.id, status);
  });
  socket.on(AiSocketEvents.CHAT_GONE, ({ chatId }: AiChatGone) => {
    feed.gone.push(chatId);
    feed.chats.delete(chatId);
  });
  const answer = await emitWithAck(socket, AiSocketEvents.WATCH_CHATS, { area: "notes" }) as AiWatchChatsAck;
  if (!answer.success) throw new Error(answer.error);
  for (const status of answer.chats) if (!feed.chats.has(status.id)) feed.chats.set(status.id, status);
  return feed;
}
