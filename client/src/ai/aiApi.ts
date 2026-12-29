import type {
  AiApprovalAnswerDTO, AiChangesRequestDTO, AiChoiceDTO, AiChangesResultDTO, AiChangeTextsDTO, AiChatsDTO, AiFavoritesDTO, AiLastChoiceDTO,
  AiNewChatDTO, AiPromptDTO, AiProvidersDTO, AiRefreshDTO, AiRenameDTO, AiStopDTO,
} from "shared/DTO/ai/chats.js";
import type { AiContextDTO, AiContextRequestDTO, AiExpandDTO, AiExpandResultDTO, AiLibraryDTO, AiStartersDTO } from "shared/DTO/ai/library.js";
import type { AiDeviceDTO, AiDevicesDTO, AiLockDTO, AiUnlockRequestDTO } from "shared/DTO/ai/types.js";
import type { AiAreaId, AiChatSnapshot, AiChatSummary, AiModelRef, AiPicture } from "shared/domain/ai/chat.js";
import { readFailure, requestJson, send } from "src/api/request.js";
import { bearerHeaders } from "src/api/requestHeaders.js";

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

export const getAiProviders = (signal?: AbortSignal): Promise<AiProvidersDTO> =>
  requestJson(`${AI_URL}/providers`, "The state of the agents could not be read", { signal });

export const refreshAiProvider = (providerId: string, area: AiAreaId): Promise<AiProvidersDTO> =>
  requestJson(`${AI_URL}/providers/${providerId}/refresh`, "The agent could not be asked", { method: "POST", body: JSON.stringify({ area } satisfies AiRefreshDTO) }, toChatError);

export const chooseAiModel = (chatId: string, choice: AiChoiceDTO): Promise<void> =>
  requestJson(`${AI_URL}/chats/${chatId}/choice`, "The model could not be chosen", { method: "POST", body: JSON.stringify(choice) }, toChatError);

export const chooseAiModelForNewChats = (choice: AiLastChoiceDTO): Promise<void> =>
  requestJson(`${AI_URL}/choice`, "The model could not be chosen", { method: "PUT", body: JSON.stringify(choice) }, toChatError);

export const setAiFavorites = (favorites: AiModelRef[]): Promise<void> =>
  requestJson(`${AI_URL}/favorites`, "The favourites could not be saved", { method: "PUT", body: JSON.stringify({ favorites } satisfies AiFavoritesDTO) }, toChatError);

export const getAiChats = async (area: AiAreaId, signal?: AbortSignal): Promise<AiChatSummary[]> =>
  (await requestJson<AiChatsDTO>(`${AI_URL}/chats?area=${area}`, "The chats could not be read", { signal })).chats;

export const getAiChat = (chatId: string): Promise<AiChatSnapshot> =>
  requestJson(`${AI_URL}/chats/${chatId}`, "The chat could not be read", {}, toChatError);

export const createAiChat = (area: AiAreaId, providerId: string): Promise<AiChatSnapshot> =>
  requestJson(`${AI_URL}/chats`, "The chat could not be made", { method: "POST", body: JSON.stringify({ area, ...(providerId && { providerId }) } satisfies AiNewChatDTO) }, toChatError);

export const renameAiChat = (chatId: string, title: string): Promise<void> =>
  requestJson(`${AI_URL}/chats/${chatId}`, "The chat could not be renamed", { method: "PATCH", body: JSON.stringify({ title } satisfies AiRenameDTO) }, toChatError);

export const deleteAiChat = (chatId: string): Promise<void> =>
  requestJson(`${AI_URL}/chats/${chatId}`, "The chat could not be deleted", { method: "DELETE" }, toChatError);

export const sendAiPrompt = (chatId: string, prompt: AiPromptDTO): Promise<void> =>
  requestJson(`${AI_URL}/chats/${chatId}/prompts`, "The message could not be sent", { method: "POST", body: JSON.stringify(prompt) }, toChatError);

export const addAiPicture = (chatId: string, file: File): Promise<AiPicture> =>
  requestJson(`${AI_URL}/chats/${chatId}/pictures?name=${encodeURIComponent(file.name || "Pasted picture")}`, "A picture could not be added",
    { method: "POST", headers: { "Content-Type": file.type, ...bearerHeaders() }, body: file }, toChatError);

export async function getAiPicture(chatId: string, pictureId: string, signal?: AbortSignal): Promise<Blob> {
  const response = await send(`${AI_URL}/chats/${chatId}/pictures/${pictureId}`, { headers: bearerHeaders(), signal });
  if (!response.ok) throw await toChatError(response, "The picture could not be read");
  return response.blob();
}

export const stopAiAnswer = (chatId: string, answerId: string): Promise<void> =>
  requestJson(`${AI_URL}/chats/${chatId}/stop`, "The answer could not be stopped", { method: "POST", body: JSON.stringify({ answerId } satisfies AiStopDTO) }, toChatError);

export const answerAiApproval = (chatId: string, approvalId: string, choiceId: string): Promise<void> =>
  requestJson(`${AI_URL}/chats/${chatId}/approvals/${approvalId}`, "Your answer could not be sent", { method: "POST", body: JSON.stringify({ choiceId } satisfies AiApprovalAnswerDTO) }, toChatError);

export const getAiChangeTexts = (chatId: string, changeId: number, signal?: AbortSignal): Promise<AiChangeTextsDTO> =>
  requestJson(`${AI_URL}/chats/${chatId}/changes/${changeId}`, "The change could not be read", { signal }, toChatError);

const decide = (chatId: string, what: "undo" | "keep", request: AiChangesRequestDTO, fallback: string): Promise<AiChangesResultDTO> =>
  requestJson(`${AI_URL}/chats/${chatId}/changes/${what}`, fallback, { method: "POST", body: JSON.stringify(request) }, toChatError);

export const undoAiChanges = (chatId: string, changes: number[]) => decide(chatId, "undo", { changes }, "The change could not be undone");

export const keepAiChanges = (chatId: string, changes: number[]) => decide(chatId, "keep", { changes }, "The change could not be kept");

export const getAiLibrary = (note: string | undefined, signal?: AbortSignal): Promise<AiLibraryDTO> =>
  requestJson(`${AI_URL}/library${note ? `?note=${encodeURIComponent(note)}` : ""}`, "The prompts could not be read", { signal }, toChatError);

export const expandAiPrompt = (request: AiExpandDTO): Promise<AiExpandResultDTO> =>
  requestJson(`${AI_URL}/library/expand`, "The prompt could not be read", { method: "POST", body: JSON.stringify(request) }, toChatError);

export const addAiStarterNotes = (): Promise<AiStartersDTO> =>
  requestJson(`${AI_URL}/library/starters`, "The notes could not be added", { method: "POST" }, toChatError);

export const previewAiContext = (request: AiContextRequestDTO, signal: AbortSignal): Promise<AiContextDTO> =>
  requestJson(`${AI_URL}/library/context`, "Could not preview the context", { method: "POST", body: JSON.stringify(request), signal }, toChatError);
