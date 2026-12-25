import type { AiNoteChange } from "shared/domain/ai/chat.js";
import { countChangedLines } from "shared/domain/ai/lineDiff.js";
import { isSameText, readNoteNow, type NoteText } from "src/api/notes/vaultMemory.js";
import { writeInTurn } from "src/api/notes/vaultQueue.js";
import { hashContent } from "src/api/notes/vaultStore.js";
import { corePool } from "src/db.js";
import agentChangeModel from "./agentChangeModel.js";
import type { AgentChangeDB } from "./types.js";

/** What a change of a note is stored as, from its two texts. */
export function describeChange(before: NoteText | null, after: NoteText | null): Pick<AgentChangeDB, "kind" | "state" | "before_text" | "after_text" | "after_hash" | "added" | "removed"> {
  const isKept = (text: NoteText | null) => text === null || text.bytes !== null;
  const isWhole = isKept(before) && isKept(after);
  return {
    kind: before === null ? "new" : after === null ? "deleted" : "changed",
    state: isWhole ? "open" : "lost",
    before_text: before?.bytes ?? null,
    after_text: after?.bytes ?? null,
    after_hash: isWhole ? after?.hash ?? null : null,
    ...(isWhole ? countChangedLines(before?.bytes?.toString("utf8") ?? null, after?.bytes?.toString("utf8") ?? null) : { added: 0, removed: 0 }),
  };
}

export const textBefore = ({ before_text }: Pick<AgentChangeDB, "before_text">): NoteText | null =>
  before_text && { hash: hashContent(before_text), bytes: before_text };

/** The changes to show, by answer. A draft is none yet. */
export async function readChanges(chatId: string): Promise<Map<string, AiNoteChange[]>> {
  const changes = new Map<string, AiNoteChange[]>();
  for (const { answer_id: answerId, state, ...row } of await agentChangeModel.listChanges(corePool, chatId)) {
    if (state === "draft") continue;
    const { id, path, kind, added, removed } = row;
    changes.set(answerId, [...changes.get(answerId) ?? [], { id, path, kind, state, added, removed }]);
  }
  return changes;
}

/**
 * Settles what was left when the server ended in the middle of an answer. A note the agent had named, and that
 * nobody looked at again, is compared with the disk. If it has another text now, that can be the GM's too, so
 * it is listed as `edited` and an Undo writes nothing. Without a vault it is tried again when the chat is
 * next read from the database. Not for a chat whose answer runs.
 */
export async function settleDrafts(chatId: string): Promise<void> {
  for (const draft of await agentChangeModel.listDrafts(corePool, chatId)) {
    try {
      const { vaultId, text } = await writeInTurn(() => readNoteNow(draft.path));
      if (vaultId !== draft.vault_id) continue;
      const before = textBefore(draft);
      if (isSameText(before, text)) {
        await agentChangeModel.deleteChange(corePool, draft.id);
        continue;
      }
      const change = describeChange(before, text);
      // Writing a deleted note anew replaces nothing, so that can stay possible.
      const isUnsure = change.state === "open" && text !== null;
      await agentChangeModel.updateChange(corePool, { ...draft, ...change, ...(isUnsure && { state: "edited", after_hash: null }) });
    } catch (error) {
      console.error("A note an interrupted AI answer had named could not be looked at:", error instanceof Error ? error.name : "unknown error");
    }
  }
}
