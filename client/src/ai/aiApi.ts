import type { AiDeviceDTO, AiDevicesDTO, AiLockDTO, AiUnlockRequestDTO } from "shared/DTO/ai/types.js";
import { requestJson } from "src/api/request.js";

const AI_URL = "/api/ai";

export const getAiLock = (signal?: AbortSignal): Promise<AiLockDTO> =>
  requestJson(`${AI_URL}/lock`, "The AI lock could not be read", { signal });

/** On a new browser the answer also sets the cookie that makes it a known one. */
export const unlockAi = (request: AiUnlockRequestDTO): Promise<AiLockDTO> =>
  requestJson(`${AI_URL}/unlock`, "AI could not be unlocked", { method: "POST", body: JSON.stringify(request) });

export const lockAi = (): Promise<AiLockDTO> =>
  requestJson(`${AI_URL}/lock`, "AI could not be locked", { method: "POST" });

export const getAiDevices = async (signal?: AbortSignal): Promise<AiDeviceDTO[]> =>
  (await requestJson<AiDevicesDTO>(`${AI_URL}/devices`, "The devices could not be read", { signal })).devices;

export const removeAiDevice = (id: number): Promise<void> =>
  requestJson(`${AI_URL}/devices/${id}`, "The device could not be removed", { method: "DELETE" });
