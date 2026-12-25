import type { AiLockDTO } from "shared/DTO/ai/types.js";
import type { AiChatSnapshot } from "shared/domain/ai/chat.js";
import type { AiStep } from "shared/domain/ai/lock.js";

export const AiSocketEvents = {
  /** Server to client, on connecting and on every change: `AiLockDTO`. */
  LOCK: "ai:lock",
  /** Client to server, answered while locked too: `AiLockReadAck`. */
  READ_LOCK: "ai:lock:read",
  /** Client to server, `AiWatchRequest`: hear of this chat, and of no other one from now on. */
  WATCH: "ai:chat:watch",
  /** Server to client: `AiNumberedUpdate`. After a gap in the numbers, or another `run`, watch again. */
  UPDATE: "ai:chat:update",
} as const;

export interface AiWatchRequest {
  chatId: string;
}

/** `isGone`: there is no such chat, and asking again is of no use. */
export type AiWatchAck = { success: true; snapshot: AiChatSnapshot } | (AiRefusedAck & { isGone?: true });

export type AiLockReadAck = { success: true; lock: AiLockDTO } | AiRefusedAck;

/** The answer to any event behind the lock. `aiStep` is missing when the lock is not the reason. */
export interface AiRefusedAck {
  success: false;
  error: string;
  aiStep?: AiStep;
}
