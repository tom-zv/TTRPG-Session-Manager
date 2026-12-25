import type { AiAreaId, AiNoteContext } from "shared/domain/ai/chat.js";

/** What the page around the chat gives it. The chat itself knows no page. */
export interface AiChatArea {
  id: AiAreaId;
  /** The note being read, or null. */
  activeNote: AiNoteContext | null;
  notePaths: string[];
  assetPaths: string[];
  openNote: (path: string) => void;
  /** Brings the files up to date before an agent reads them. Answers why it could not, and then nothing is sent. */
  settle: () => Promise<string | null>;
  /** An agent may have changed files just now. */
  look: () => void;
}
