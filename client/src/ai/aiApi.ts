import type { AiChangesRequestDTO, AiChangesResultDTO, AiChangeTextsDTO, AiChatsDTO, AiPromptDTO, AiProviderDTO, AiProvidersDTO } from "shared/DTO/ai/chats.js";
import type { AiDeviceDTO, AiDevicesDTO, AiLockDTO, AiUnlockRequestDTO } from "shared/DTO/ai/types.js";
import type { AiAreaId, AiChatSnapshot, AiChatSummary } from "shared/domain/ai/chat.js";
import { readFailure, requestJson } from "src/api/request.js";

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

/** A refused chat request. */
export class AiChatError extends Error {
  constructor(message: string, readonly status: number, /** The lock is the reason. */ readonly isLocked: boolean) {
    super(message);
  }
}

const toChatError = async (response: Response, fallback: string): Promise<Error> => {
  const { message, body } = await readFailure(response, fallback);
  const isLocked = response.status === 403 && typeof body.details === "object" && body.details !== null && "aiStep" in body.details;
  return new AiChatError(message, response.status, isLocked);
};

export const getAiProviders = async (signal?: AbortSignal): Promise<AiProviderDTO[]> =>
  (await requestJson<AiProvidersDTO>(`${AI_URL}/providers`, "The state of the agents could not be read", { signal })).providers;

export const getAiChats = async (area: AiAreaId, signal?: AbortSignal): Promise<AiChatSummary[]> =>
  (await requestJson<AiChatsDTO>(`${AI_URL}/chats?area=${area}`, "The chats could not be read", { signal })).chats;

export const createAiChat = (area: AiAreaId): Promise<AiChatSnapshot> =>
  requestJson(`${AI_URL}/chats`, "The chat could not be made", { method: "POST", body: JSON.stringify({ area }) }, toChatError);

export const sendAiPrompt = (chatId: string, prompt: AiPromptDTO): Promise<void> =>
  requestJson(`${AI_URL}/chats/${chatId}/prompts`, "The message could not be sent", { method: "POST", body: JSON.stringify(prompt) }, toChatError);

export const stopAiAnswer = (chatId: string, answerId: string): Promise<void> =>
  requestJson(`${AI_URL}/chats/${chatId}/stop`, "The answer could not be stopped", { method: "POST", body: JSON.stringify({ answerId }) }, toChatError);

export const answerAiApproval = (chatId: string, approvalId: string, choiceId: string): Promise<void> =>
  requestJson(`${AI_URL}/chats/${chatId}/approvals/${approvalId}`, "Your answer could not be sent", { method: "POST", body: JSON.stringify({ choiceId }) }, toChatError);

export const getAiChangeTexts = (chatId: string, changeId: number, signal?: AbortSignal): Promise<AiChangeTextsDTO> =>
  requestJson(`${AI_URL}/chats/${chatId}/changes/${changeId}`, "The change could not be read", { signal }, toChatError);

const decide = (chatId: string, what: "undo" | "keep", request: AiChangesRequestDTO, fallback: string): Promise<AiChangesResultDTO> =>
  requestJson(`${AI_URL}/chats/${chatId}/changes/${what}`, fallback, { method: "POST", body: JSON.stringify(request) }, toChatError);

export const undoAiChanges = (chatId: string, changes: number[]) => decide(chatId, "undo", { changes }, "The change could not be undone");

export const keepAiChanges = (chatId: string, changes: number[]) => decide(chatId, "keep", { changes }, "The change could not be kept");
