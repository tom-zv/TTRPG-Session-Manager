import type { AiProfile, AiPrompt } from "shared/domain/ai/library.js";
import type { AiNoteContext } from "shared/domain/ai/chat.js";

/** A prompt as the list shows it. Its text stays at the server, which reads it anew when it is used. */
export type AiPromptInfo = Omit<AiPrompt, "template">;
export type AiProfileInfo = Pick<AiProfile, "name" | "path" | "model" | "agent" | "readOnly" | "problems">;

/** Answer of `GET /api/ai/library?note=`: what the vault offers now, read for this request. */
export interface AiLibraryDTO {
  prompts: AiPromptInfo[];
  profiles: AiProfileInfo[];
  /** The path of the profile that a chat beside `note` starts with, or null. */
  matched: string | null;
}

/** Body of `POST /api/ai/library/expand`: a message that starts with `/`, before it is sent. */
export interface AiExpandDTO {
  /** The agent whose own commands come first. */
  providerId: string;
  text: string;
  /** The open note, when it goes along. */
  activeNote?: AiNoteContext;
}

/** `prompt` is null when the message names none. A 400 says why the prompt cannot be used with it. */
export interface AiExpandResultDTO {
  prompt: {
    name: string;
    path: string;
    readOnly: boolean;
    /** Only for a prompt with `autoSend: false`: its full text, to be looked over instead of sent. */
    text?: string;
  } | null;
}

/** Answer of `POST /api/ai/library/starters`: the paths written, and those that were there already. */
export interface AiStartersDTO {
  added: string[];
  kept: string[];
}

/** POST /api/ai/library/context. Only the command is needed from the draft. */
export interface AiContextRequestDTO {
  providerId: string;
  command?: string;
  prompt?: string;
  beside?: string;
  /** For an existing conversation this is its fixed profile, including null for none. */
  profile?: string | null;
  fixed: boolean;
  modelByHand?: boolean;
}

export interface AiContextDTO {
  profile: string | null;
  prompt: string | null;
  paths: string[];
  missing: string[];
}
