import type { AiLockDTO } from "shared/DTO/ai/types.js";
import type { AiStep } from "shared/domain/ai/lock.js";

export const AiSocketEvents = {
  /** Server to client, on connecting and on every change: `AiLockDTO`. */
  LOCK: "ai:lock",
  /** Client to server, answered while locked too: `AiLockReadAck`. */
  READ_LOCK: "ai:lock:read",
} as const;

export type AiLockReadAck = { success: true; lock: AiLockDTO } | AiRefusedAck;

/** The answer to any event behind the lock. `aiStep` is missing when the session itself has ended. */
export interface AiRefusedAck {
  success: false;
  error: string;
  aiStep?: AiStep;
}
