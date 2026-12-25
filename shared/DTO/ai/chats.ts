import type { AiAreaId, AiChatSummary, AiCommand, AiModel, AiModelChoice, AiModelRef, AiNoteChange, AiNoteContext, AiNotice } from "shared/domain/ai/chat.js";

/** Answer of `GET /api/ai/chats?area=`, the last used first. Chats without a message and without a name are left out. */
export interface AiChatsDTO {
  chats: AiChatSummary[];
}

/** Body of `PATCH /api/ai/chats/:id`. A name given here is never replaced by the first message. */
export interface AiRenameDTO {
  title: string;
}

/** Body of `POST /api/ai/chats`. */
export interface AiNewChatDTO {
  area: AiAreaId;
  /** The one the picker showed. Left out, or without a program, the one used last. */
  providerId?: string;
}

/**
 * Body of `POST /api/ai/chats/:id/prompts`. `id` is a UUID made by the client: sent again after a lost
 * reply it runs nothing new. Another prompt during an answer is a 409.
 */
export interface AiPromptDTO {
  id: string;
  text: string;
  activeNote?: AiNoteContext;
  /** Paths of notes, at most `MAX_AI_PINNED`. */
  pinned?: string[];
  /**
   * Ids of pictures of this chat, at most `MAX_AI_PICTURES`. Each is added before by
   * `POST /api/ai/chats/:id/pictures?name=` with its bytes as the body, which answers an `AiPicture`.
   */
  pictures?: string[];
  /** The path of the prompt whose text `text` is, looked over before sending: nothing is filled in again. */
  prompt?: string;
  /** Makes this message read-only. A profile or prompt can make it so without this. */
  readOnly?: boolean;
  /**
   * The next three count for a chat's first message only. `profile` is the path of the one chosen by hand, or
   * null for none; left out, the prompt's, then the note's, then the folder's counts.
   */
  profile?: string | null;
  /** The note being read, whether or not it goes along: it says which profile applies. */
  beside?: string;
  /** The model was picked for this chat: no profile or prompt changes it. */
  modelByHand?: boolean;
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
  /** What else `agent:` of a prompt or profile can call it. */
  aliases: string[];
  /** Its program runs now. It starts with the first message and ends when it is idle. */
  isRunning: boolean;
  /** Why it cannot be used. Null does not mean that it is signed in: only a message shows that. */
  problem: AiNotice | null;
  /** As its program last told them; empty until it ran once. */
  models: AiModel[];
  commands: AiCommand[];
  /** False when it said that it takes no pictures. */
  takesPictures: boolean;
  /** What the GM chose last: a new chat starts with it. */
  choice: AiModelChoice | null;
}

/** Answer of `GET /api/ai/providers`. */
export interface AiProvidersDTO {
  providers: AiProviderDTO[];
  favorites: AiModelRef[];
  /** Who a new chat starts with. */
  newChatProviderId: string;
}

/**
 * Body of `POST /api/ai/chats/:id/choice`: what this chat answers with from the next message on. 409 during
 * an answer. Another provider than the chat's waits for that message; the chat's own takes it back.
 */
export interface AiChoiceDTO extends AiModelChoice {
  /** Left out, the chat's own. */
  providerId?: string;
}

/** Body of `PUT /api/ai/choice`: the same for a chat that is not made yet. */
export interface AiLastChoiceDTO extends AiModelChoice {
  providerId: string;
}

/** Body of `PUT /api/ai/favorites`: all of them. */
export interface AiFavoritesDTO {
  favorites: AiModelRef[];
}

/** Body of `POST /api/ai/providers/:id/refresh`: asks the program anew, and starts it for that. */
export interface AiRefreshDTO {
  area: AiAreaId;
}

/** Answer of `GET /api/ai/chats/:id/changes/:changeId`: the note before and after the answer. Null where there was none, or it was not kept. */
export interface AiChangeTextsDTO {
  before: string | null;
  after: string | null;
}

/**
 * Body of `POST /api/ai/chats/:id/changes/undo` and `/keep`: the changes meant, in any order. Undo goes
 * from the newest to the oldest. Sent again it does nothing twice.
 */
export interface AiChangesRequestDTO {
  changes: number[];
}

/** What became of each. Everyone who watches the chat is told too. */
export interface AiChangesResultDTO {
  changes: {
    id: number;
    state: AiNoteChange["state"];
    /** Why it was not undone, when asking again can help. Nothing was written then. */
    problem?: string;
  }[];
}
