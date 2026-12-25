import type { AiAreaId, AiChatSummary, AiNoteContext, AiNotice } from "shared/domain/ai/chat.js";

/** Answer of `GET /api/ai/chats?area=`, the last used first. Chats without a message are left out. */
export interface AiChatsDTO {
  chats: AiChatSummary[];
}

/** Body of `POST /api/ai/chats`. */
export interface AiNewChatDTO {
  area: AiAreaId;
}

/**
 * Body of `POST /api/ai/chats/:id/prompts`. `id` is a UUID made by the client: sent again after a lost
 * reply it runs nothing new. Another prompt during an answer is a 409.
 */
export interface AiPromptDTO {
  id: string;
  text: string;
  activeNote?: AiNoteContext;
}

/** Body of `POST /api/ai/chats/:id/stop`. Names the answer, so that a late request does not stop the next one. */
export interface AiStopDTO {
  answerId: string;
}

/** Body of `POST /api/ai/chats/:id/approvals/:approvalId`. 409 when it was answered already. */
export interface AiApprovalAnswerDTO {
  choiceId: string;
}

export interface AiProviderDTO {
  id: string;
  name: string;
  /** Its program runs now. It starts with the first message and ends when it is idle. */
  isRunning: boolean;
  /** Why it cannot be used. Null does not mean that it is signed in: only a message shows that. */
  problem: AiNotice | null;
}

/** Answer of `GET /api/ai/providers`. */
export interface AiProvidersDTO {
  providers: AiProviderDTO[];
}
