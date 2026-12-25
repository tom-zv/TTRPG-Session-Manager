import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { AiChangesResultDTO } from "shared/DTO/ai/chats.js";
import type { AiChat, AiNoteChange } from "shared/domain/ai/chat.js";
import { AiChatError, getAiChangeTexts, keepAiChanges, undoAiChanges } from "../aiApi.js";
import { AI_KEYS } from "../keys.js";
import type { AiChatArea } from "./area.js";

const NO_CHANGES: AiNoteChange[] = [];
const isLeft = ({ state }: AiNoteChange) => state !== "undone" && state !== "kept";
const canUndo = ({ state }: AiNoteChange) => state === "open";

interface ChangesOptions {
  userId: number;
  chatId: string | null;
  chat: AiChat | null;
  area: AiChatArea;
  /** The lock refused it. */
  onLocked: () => void;
}

/** What the agent changed in the shown chat, and what the GM decides about it. Their state is the server's, told through the chat. */
export function useChanges({ userId, chatId, chat, area, onLocked }: ChangesOptions) {
  const [busy, setBusy] = useState<ReadonlySet<number>>(new Set());
  const [problems, setProblems] = useState<ReadonlyMap<number, string>>(new Map());
  const [asking, setAsking] = useState<AiNoteChange[] | null>(null);
  const [comparingId, setComparingId] = useState<number | null>(null);
  // A question or a comparison is about the chat it was opened in.
  const [shownId, setShownId] = useState(chatId);
  if (shownId !== chatId) {
    setShownId(chatId);
    setAsking(null);
    setComparingId(null);
  }
  const messages = chat?.messages;
  const all = useMemo(() => messages?.flatMap(message => (message.role === "answer" && message.state !== "running" ? message.changes ?? NO_CHANGES : NO_CHANGES)) ?? NO_CHANGES, [messages]);

  async function decide(request: typeof undoAiChanges, changes: readonly AiNoteChange[]): Promise<AiChangesResultDTO["changes"]> {
    const ids = changes.map(({ id }) => id);
    if (chatId === null || ids.length === 0) return [];
    setBusy(now => new Set([...now, ...ids]));
    const tell = (results: ReadonlyMap<number, string | undefined>) => setProblems(now => {
      const next = new Map(now);
      for (const id of ids) {
        const problem = results.get(id);
        if (problem === undefined) next.delete(id);
        else next.set(id, problem);
      }
      return next;
    });
    try {
      const results = (await request(chatId, ids)).changes;
      tell(new Map(results.map(({ id, problem }) => [id, problem])));
      return results;
    } catch (error) {
      if (error instanceof AiChatError && error.isLocked) onLocked();
      const problem = error instanceof AiChatError ? error.message : "The server did not answer. Try again.";
      tell(new Map(ids.map(id => [id, problem])));
      return [];
    } finally {
      setBusy(now => new Set([...now].filter(id => !ids.includes(id))));
    }
  }

  async function takeBack(changes: readonly AiNoteChange[]): Promise<void> {
    // What is typed in an open note is saved first, so that the server sees that it was edited.
    await area.settle().catch(() => null);
    const results = await decide(undoAiChanges, changes);
    if (changes.length === 1 && results[0]?.state === "edited") setComparingId(results[0].id);
  }

  return {
    userId, chatId, all, busy, problems, asking,
    /** Those the GM has not decided about. */
    left: useMemo(() => all.filter(isLeft), [all]),
    /** The change that stands beside the note as it is now. */
    comparing: all.find(({ id }) => id === comparingId) ?? null,
    compare: (change: AiNoteChange | null) => setComparingId(change?.id ?? null),
    undo: (change: AiNoteChange) => void takeBack([change]),
    keep: (change: AiNoteChange) => void decide(keepAiChanges, [change]),
    /** Asks first when it is about more than one note. */
    undoAll: (changes: readonly AiNoteChange[]) => {
      const open = changes.filter(canUndo);
      if (new Set(open.map(({ path }) => path)).size > 1) setAsking(open);
      else void takeBack(open);
    },
    confirm: () => {
      if (asking) void takeBack(asking);
      setAsking(null);
    },
    cancel: () => setAsking(null),
  };
}

export type ChatChanges = ReturnType<typeof useChanges>;
export { canUndo, isLeft };

/** The texts of a change. Read when it is opened, and not kept after. */
export const useChangeTexts = ({ userId, chatId }: Pick<ChatChanges, "userId" | "chatId">, id: number) => useQuery({
  queryKey: AI_KEYS.change(userId, chatId ?? "", id),
  queryFn: ({ signal }) => getAiChangeTexts(chatId ?? "", id, signal),
  staleTime: 0, gcTime: 0, retry: false,
});
