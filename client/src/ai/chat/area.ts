import type { NoteDTO } from "shared/DTO/notes/types.js";
import type { AiAreaId, AiNoteContext } from "shared/domain/ai/chat.js";

/** What the page around the chat gives it. The chat itself knows no page. */
export interface AiChatArea {
  id: AiAreaId;
  /** The note being read, with the lines marked in it, or null. */
  activeNote: AiNoteContext | null;
  notePaths: string[];
  assetPaths: string[];
  openNote: (path: string) => void;
  /** Whether what is dragged is a note of the page. */
  isNoteDrag?: (data: DataTransfer) => boolean;
  /** The path of the dropped note, or null. */
  readDroppedNote?: (data: DataTransfer) => string | null;
  /** Brings the files up to date before an agent reads them. Answers why it could not, and then nothing is sent. */
  settle: () => Promise<string | null>;
  /** An agent may have changed files just now. */
  look: () => void;
  /** The note as it is on the disk now, or null when there is none at this path. */
  readNote: (path: string) => Promise<NoteDTO | null>;
  /** Saves over the text with this hash. False when the note has another one by now; nothing is written then. */
  saveNote: (path: string, content: string, baseHash: string) => Promise<boolean>;
}
