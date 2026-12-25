import type { AiStep } from "shared/domain/ai/lock.js";

/** `GET /api/ai/lock`, and the answer of unlocking and locking: what this session in this browser may do. */
export interface AiLockDTO {
  /** What is missing; null when the AI is open. */
  step: AiStep | null;
  /** Whether this browser is trusted: the password alone unlocks. Otherwise it takes a code too. */
  knownDevice: boolean;
  /** ISO time. */
  unlockedUntil: string | null;
  /** ISO time until which this browser cannot try, after too many wrong tries. */
  closedUntil: string | null;
}

/** Body of `POST /api/ai/unlock`. The password counts exactly as typed. */
export interface AiUnlockRequestDTO {
  password: string;
  /** The six digits of the authenticator app; needed when `knownDevice` is false. */
  code?: string;
}

/** `details` of a GM's 403 behind the AI lock. A player's 403 has none. */
export interface AiRefusalDetails {
  aiStep: AiStep;
}

export interface AiDeviceDTO {
  id: number;
  /** For example "Chrome on Windows". */
  label: string;
  /** The browser that asked. */
  current: boolean;
  /** ISO times. */
  addedAt: string;
  lastUsedAt: string;
  trustedUntil: string;
}

/** Answer of `GET /api/ai/devices`, the last used first. */
export interface AiDevicesDTO {
  devices: AiDeviceDTO[];
}
