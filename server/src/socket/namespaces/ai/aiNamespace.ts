import type { Namespace, Socket } from "socket.io";
import { AI_STEP_MESSAGES } from "shared/domain/ai/lock.js";
import { AiSocketEvents, type AiLockReadAck, type AiRefusedAck, type AiWatchAck, type AiWatchChatsAck } from "shared/sockets/ai/types.js";
import type { AiAreaId } from "shared/domain/ai/chat.js";
import { isAreaId } from "src/ai/areas/areas.js";
import aiChatService from "src/api/ai/chats/aiChatService.js";
import { setChatPublisher } from "src/api/ai/chats/liveChats.js";
import aiLockService, { type AiCaller } from "src/api/ai/lock/aiLockService.js";
import { HttpError } from "src/api/HttpErrors.js";
import { authenticateSession } from "src/api/auth/sessions.js";

/**
 * Who the socket speaks for now, or null once its session has ended or its user is no GM. The way in
 * and the device cookie are those of the handshake: a browser that gets its cookie later reconnects.
 */
async function readCaller(socket: Socket): Promise<AiCaller | null> {
  const session = await authenticateSession(String(socket.data.sessionToken));
  if (!session?.userDb.is_gm) return null;
  const { address, headers } = socket.handshake;
  return { user: session.userDb, sessionToken: session.sessionDb.token, headers, peer: address };
}

const ENDED: AiRefusedAck = { success: false, error: "Your session has ended" };
const FAILED: AiRefusedAck = { success: false, error: "The AI lock could not be checked" };

/** Answers what a client asks while locked; for anything else null when the AI is open, or the refusal. */
async function judge(socket: Socket, event: string): Promise<AiLockReadAck | null> {
  const caller = await readCaller(socket);
  if (!caller) return ENDED;
  const lock = await aiLockService.readLock(caller);
  if (event === AiSocketEvents.READ_LOCK) return { success: true, lock };
  return lock.step && { success: false, error: AI_STEP_MESSAGES[lock.step], aiStep: lock.step };
}

const NO_CHAT: AiWatchAck = { success: false, error: "Chat not found", isGone: true };
const NOT_WATCHED: AiWatchAck = { success: false, error: "The chat could not be read" };
const NOT_LISTED: AiWatchChatsAck = { success: false, error: "The chats could not be read" };
const LOCKED: AiRefusedAck = { success: false, error: AI_STEP_MESSAGES.locked, aiStep: "locked" };
const chatRoom = (chatId: string): string => `chat:${chatId}`;
const feedRoom = (userId: number, area: AiAreaId): string => `feed:${userId}:${area}`;

/** How often a socket that hears of a chat is looked at again, beside every change and the end of its unlock. */
const RECHECK_MS = 60_000;

/** The rest of a socket's life here is kept in its `data`. */
interface Listening {
  /** How often the lock was announced to it. */
  announcements?: number;
  recheck?: NodeJS.Timeout;
  /** The chat it asked for last. */
  wanted?: string;
}
const listening = (socket: Socket): Listening => socket.data as Listening;

/**
 * Until when the socket may hear of chats, or null when it may not now. An announcement that comes
 * while this looks can be about an end it did not see, so then it looks again.
 */
async function readListenUntil(socket: Socket): Promise<Date | null> {
  for (;;) {
    const seen = listening(socket).announcements;
    const caller = await readCaller(socket);
    const lock = caller && await aiLockService.readLock(caller);
    if (listening(socket).announcements !== seen) continue;
    return socket.connected && lock && !lock.step && lock.unlockedUntil ? new Date(lock.unlockedUntil) : null;
  }
}

function stopListening(socket: Socket): void {
  clearTimeout(listening(socket).recheck);
  for (const room of socket.rooms) if (room !== socket.id) void socket.leave(room);
}

/** Looks at the lock again when the unlock runs out, which nobody announces. */
function recheckBefore(socket: Socket, until: Date): void {
  clearTimeout(listening(socket).recheck);
  const wait = Math.min(Math.max(until.getTime() - Date.now(), 1), RECHECK_MS);
  listening(socket).recheck = setTimeout(() => void announce(socket), wait).unref();
}

/** Lets the socket hear of one chat of its user, and of no other. */
async function watch(socket: Socket, chatId: unknown): Promise<AiWatchAck> {
  if (typeof chatId !== "string") return NO_CHAT;
  listening(socket).wanted = chatId;
  const follow = await aiChatService.watchChat(Number(socket.data.user?.id), chatId);
  const until = await readListenUntil(socket);
  if (!until) return LOCKED;
  // The browser went on to another chat meanwhile, and its answer may have been quicker.
  if (listening(socket).wanted !== chatId) return NOT_WATCHED;
  const snapshot = follow(() => {
    for (const room of socket.rooms) if (room.startsWith("chat:")) void socket.leave(room);
    void socket.join(chatRoom(chatId));
    recheckBefore(socket, until);
  });
  return { success: true, snapshot };
}

/** Lets the socket hear the state of every chat of its user in one area. */
async function watchChats(socket: Socket, area: AiAreaId): Promise<AiWatchChatsAck> {
  const userId = Number(socket.data.user?.id);
  const until = await readListenUntil(socket);
  if (!until) return LOCKED;
  const room = feedRoom(userId, area);
  // Joined before the chats are read: a change meanwhile is told, and comes after this answer.
  void socket.join(room);
  recheckBefore(socket, until);
  const chats = await aiChatService.listStatuses(userId, area);
  // The lock closed while they were read.
  return socket.rooms.has(room) ? { success: true, chats } : LOCKED;
}

/** The socket runs after `socketAuth` and `requireGmSocket`. */
export const initAiNamespace = (namespace: Namespace): void => {
  setChatPublisher({
    update: update => { namespace.to(chatRoom(update.chatId)).emit(AiSocketEvents.UPDATE, update); },
    status: (userId, area, status) => { namespace.to(feedRoom(userId, area)).emit(AiSocketEvents.CHAT_STATE, status); },
    gone: (userId, area, chatId) => { namespace.to(feedRoom(userId, area)).emit(AiSocketEvents.CHAT_GONE, { chatId }); },
  });
  namespace.use(async (socket, next) => {
    try {
      const caller = await readCaller(socket);
      if (!caller) return next(new Error(ENDED.error));
      const { step } = await aiLockService.readLock(caller);
      // While locked a socket may connect: it hears of the lock and nothing else.
      if (step === "elsewhere" || step === "off") return next(new Error(AI_STEP_MESSAGES[step]));
      next();
    } catch (error) {
      console.error("AI socket check failed:", error);
      next(new Error(FAILED.error));
    }
  });

  namespace.on("connection", (socket) => {
    // Every event passes this door, also one a later feature adds: its handler runs only when the AI is
    // open at that moment. Events are judged one after another, so they keep their order.
    let last = Promise.resolve();
    socket.use(([event, ...args], next) => {
      last = last.then(async () => {
        const answer = await judge(socket, String(event)).catch((error: unknown) => {
          console.error("AI socket check failed:", error);
          return FAILED;
        });
        if (!answer) return next();
        const ack: unknown = args.at(-1);
        if (typeof ack === "function") ack(answer);
        if (answer === ENDED) socket.disconnect();
      });
    });
    socket.on(AiSocketEvents.WATCH, (request: unknown, ack: unknown) => {
      if (typeof ack !== "function") return;
      const chatId: unknown = typeof request === "object" && request !== null ? Reflect.get(request, "chatId") : undefined;
      watch(socket, chatId).then(answer => { ack(answer); }, (error: unknown) => {
        const isGone = error instanceof HttpError && error.statusCode === 404;
        if (!isGone) console.error("An AI chat could not be watched:", error);
        ack(isGone ? NO_CHAT : NOT_WATCHED);
      });
    });
    socket.on(AiSocketEvents.WATCH_CHATS, (request: unknown, ack: unknown) => {
      if (typeof ack !== "function") return;
      const area: unknown = typeof request === "object" && request !== null ? Reflect.get(request, "area") : undefined;
      if (!isAreaId(area)) { ack(NOT_LISTED); return; }
      watchChats(socket, area).then(answer => { ack(answer); }, (error: unknown) => {
        console.error("The AI chats could not be listed:", error);
        ack(NOT_LISTED);
      });
    });
    socket.on("disconnect", () => { clearTimeout(listening(socket).recheck); });
    void announce(socket);
  });
};

/** Tells the socket what it may do now. From an end of the lock on it hears of no chat. */
async function announce(socket: Socket): Promise<void> {
  listening(socket).announcements = (listening(socket).announcements ?? 0) + 1;
  try {
    const caller = await readCaller(socket);
    const lock = caller && await aiLockService.readLock(caller);
    if (!lock?.unlockedUntil) stopListening(socket);
    else if (socket.rooms.size > 1) recheckBefore(socket, new Date(lock.unlockedUntil));
    if (lock) socket.emit(AiSocketEvents.LOCK, lock);
    if (!lock || lock.step === "off") socket.disconnect();
  } catch (error) {
    // What cannot be checked is not told. The browser asks for the chat again.
    stopListening(socket);
    socket.disconnect();
    console.error("AI lock could not be announced:", error);
  }
}

export async function announceAiLockTo(namespace: Namespace, userId: number): Promise<void> {
  await Promise.all([...namespace.sockets.values()].filter(socket => socket.data.user?.id === userId).map(announce));
}
