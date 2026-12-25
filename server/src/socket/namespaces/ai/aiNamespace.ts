import type { Namespace, Socket } from "socket.io";
import { AI_STEP_MESSAGES } from "shared/domain/ai/lock.js";
import { AiSocketEvents, type AiLockReadAck, type AiRefusedAck } from "shared/sockets/ai/types.js";
import aiLockService, { type AiCaller } from "src/api/ai/lock/aiLockService.js";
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

/** The socket runs after `socketAuth` and `requireGmSocket`. */
export const initAiNamespace = (namespace: Namespace): void => {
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
    void announce(socket);
  });
};

async function announce(socket: Socket): Promise<void> {
  try {
    const caller = await readCaller(socket);
    const lock = caller && await aiLockService.readLock(caller);
    if (lock) socket.emit(AiSocketEvents.LOCK, lock);
    if (!lock || lock.step === "off") socket.disconnect();
  } catch (error) {
    // Nothing is opened by this: every event is judged on its own.
    console.error("AI lock could not be announced:", error);
  }
}

export async function announceAiLockTo(namespace: Namespace, userId: number): Promise<void> {
  await Promise.all([...namespace.sockets.values()].filter(socket => socket.data.user?.id === userId).map(announce));
}
