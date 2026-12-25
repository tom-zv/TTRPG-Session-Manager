import type { AiAreaId, AiNoteContext } from "shared/domain/ai/chat.js";
import type { ChangeWatch } from "src/api/ai/changes/changeTracker.js";
import { notesArea } from "./notesArea.js";

/** A part of the app the GM chats in: where its agent works and what it is told. */
export interface AiArea {
  /** The folder the agent works in, or the error that says why there is none. */
  folder: () => Promise<string>;
  /** Standing instructions of every session. */
  instructions: readonly string[];
  /** Keeps away what must not happen while an agent works there. Throws when it cannot now. Answers the release. */
  hold: () => () => void;
  /** Runs at the start of a turn, which does not wait for it. */
  beforeTurn: () => void;
  /** Follows what the agent of this answer changes, from its `ready` on. */
  watchChanges: (answerId: string) => ChangeWatch;
  /** The notes sent along with a prompt, their paths checked, as texts for the agent. */
  describeContext: (activeNote: AiNoteContext | undefined, pinned: readonly string[]) => string[];
}

const AREAS: Record<AiAreaId, AiArea> = { notes: notesArea };

export const isAreaId = (value: unknown): value is AiAreaId => typeof value === "string" && Object.hasOwn(AREAS, value);
export const getArea = (id: AiAreaId): AiArea => AREAS[id];
