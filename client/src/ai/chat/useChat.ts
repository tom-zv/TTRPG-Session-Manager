import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { AiPromptDTO } from "shared/DTO/ai/chats.js";
import type { AiLockDTO } from "shared/DTO/ai/types.js";
import type { AiChat, AiNotice } from "shared/domain/ai/chat.js";
import { runningAnswer } from "shared/domain/ai/chatUpdates.js";
import { AiSocketEvents } from "shared/sockets/ai/types.js";
import { useStableCallback } from "src/hooks/useStableCallback.js";
import { disconnectSocket, getSocket } from "src/services/SocketService/socket.js";
import { AiChatError, answerAiApproval, createAiChat, getAiChats, sendAiPrompt, stopAiAnswer } from "../aiApi.js";
import { AI_KEYS } from "../keys.js";
import { useAiProviders } from "../useAiProviders.js";
import type { AiChatArea } from "./area.js";
import { useChanges } from "./useChanges.js";
import { createChatFeed, type ChatFeed, type FeedState } from "./chatFeed.js";

export interface Draft {
  text: string;
  activeNoteOff: boolean;
}

const NO_FEED: FeedState = { chat: null, isOffline: false };
const chatKey = (userId: number, area: string) => `ttrpg:ai:chat:${userId}:${area}`;
const GO_ON = "Go on where you stopped.";

interface ChatOptions {
  userId: number;
  area: AiChatArea;
  /** The lock is open. Only then anything is asked of the server. */
  isOpen: boolean;
  onLock: (lock: AiLockDTO) => void;
  /** A refusal that the lock can be the reason of. */
  onRefused: () => void;
}

/**
 * The chat that is shown. What is typed and which chat it is outlive the lock; the connection does not: the
 * server looks at the browser's cookie when it is made, so each unlock makes a new one.
 */
export function useChat({ userId, area, isOpen, onLock, onRefused }: ChatOptions) {
  const client = useQueryClient();
  const key = chatKey(userId, area.id);
  const [chatId, setChatId] = useState(() => localStorage.getItem(key));
  const [draft, setDraft] = useState<Draft>({ text: "", activeNoteOff: false });
  const [problem, setProblem] = useState<AiNotice | null>(null);
  /** The answer whose notice was closed. */
  const [closed, setClosed] = useState<string | null>(null);
  /** The message on its way. Sent again it keeps its id, so that it is never asked twice. */
  const [sending, setSending] = useState<AiPromptDTO | null>(null);
  const unconfirmed = useRef<{ prompt: AiPromptDTO; chatId: string | null } | null>(null);
  const [feed, setFeed] = useState<ChatFeed | null>(null);
  const { chat, isOffline } = useSyncExternalStore(feed?.subscribe ?? noSubscription, feed?.getState ?? noFeed);

  const show = (id: string | null) => {
    setChatId(id);
    setProblem(null);
    if (id === null) localStorage.removeItem(key);
    else localStorage.setItem(key, id);
  };
  const reread = useStableCallback(() => { void client.invalidateQueries({ queryKey: AI_KEYS.chats(userId, area.id) }); });
  const heardLock = useStableCallback(onLock);
  const wasRefused = useStableCallback(onRefused);
  const look = useStableCallback(area.look);
  const isGone = useStableCallback(() => show(null));

  useEffect(() => {
    if (!isOpen) return;
    const socket = getSocket("/ai");
    socket.on(AiSocketEvents.LOCK, heardLock);
    return () => {
      socket.off(AiSocketEvents.LOCK, heardLock);
      disconnectSocket("/ai");
    };
  }, [isOpen, heardLock]);

  useEffect(() => {
    if (!isOpen) return;
    const next = createChatFeed(getSocket("/ai"), chatId, {
      onUpdate: update => {
        if (update.type === "tool" && (update.call.state === "done" || update.call.state === "failed")) look();
        if (update.type === "end" || update.type === "changes") look();
        if (update.type === "end" || update.type === "prompt") reread();
      },
      onSnapshot: look,
      onGone: isGone,
      onRefused: wasRefused,
    });
    // The feed belongs to the connection, which only an effect may open.
    // oxlint-disable-next-line react/react-compiler
    setFeed(next);
    return () => {
      next.end();
      setFeed(null);
    };
  }, [isOpen, chatId, isGone, look, reread, wasRefused]);

  const providers = useAiProviders(userId, isOpen);
  const recent = useQuery({ queryKey: AI_KEYS.chats(userId, area.id), queryFn: ({ signal }) => getAiChats(area.id, signal), enabled: isOpen, staleTime: 0 });

  const fail = (title: string, error: unknown) => {
    if (error instanceof AiChatError && error.isLocked) onRefused();
    setProblem({ tone: "error", title, message: error instanceof Error ? error.message : "Something went wrong. Try again." });
  };

  const changes = useChanges({ userId, chatId, chat, area, onLocked: onRefused });

  // Its reply was lost, but the message arrived.
  const arrived = sending === null && chat && unconfirmed.current && chat.messages.some(({ id }) => id === unconfirmed.current?.prompt.id);
  useEffect(() => {
    if (!arrived) return;
    const { text } = unconfirmed.current!.prompt;
    unconfirmed.current = null;
    // oxlint-disable-next-line react/react-compiler
    setDraft(now => (now.text === text ? { ...now, text: "" } : now));
    setProblem(null);
  }, [arrived]);

  async function send(text: string, activeNote: AiPromptDTO["activeNote"], isDraft: boolean): Promise<void> {
    if (sending) return;
    const before = unconfirmed.current;
    const isSame = before !== null && before.prompt.text === text && before.chatId === chatId && before.prompt.activeNote?.path === activeNote?.path;
    const prompt: AiPromptDTO = isSame ? before.prompt : { id: crypto.randomUUID(), text, ...(activeNote && { activeNote }) };
    setSending(prompt);
    setProblem(null);
    try {
      // The agent reads the files, so what is typed in them goes first.
      const unsettled = await area.settle();
      if (unsettled) return setProblem({ tone: "error", title: "Not sent", message: unsettled });
      let id = chatId;
      if (id === null) {
        id = (await createAiChat(area.id)).chat.id;
        show(id);
      }
      unconfirmed.current = { prompt, chatId: id };
      await sendAiPrompt(id, prompt);
      unconfirmed.current = null;
      if (isDraft) setDraft(now => (now.text === text ? { ...now, text: "" } : now));
    } catch (error) {
      fail("Not sent", error);
    } finally {
      setSending(null);
    }
  }

  const running = chat && runningAnswer(chat.messages);
  const last = chat?.messages.at(-1);
  const notice = problem ?? (last?.role === "answer" && last.notice && last.id !== closed ? last.notice : null);
  const lastAsked = chat ? [...chat.messages].reverse().find(message => message.role === "user") : undefined;
  return {
    chatId, chat, changes, isOffline, draft, setDraft, notice,
    providers: providers.data ?? [],
    recent: (recent.data ?? []).filter(({ id }) => id !== chatId),
    listError: recent.error?.message,
    isBusy: sending !== null || running !== null && running !== undefined,
    canStop: Boolean(running),
    newChat: () => show(null),
    openChat: show,
    send: () => send(draft.text, !draft.activeNoteOff && area.activeNote ? area.activeNote : undefined, true),
    goOn: () => send(GO_ON, undefined, false),
    /** Asks again what failed, or sends again what did not arrive. */
    retry: () => (problem ? send(draft.text, !draft.activeNoteOff && area.activeNote ? area.activeNote : undefined, true)
      : lastAsked?.role === "user" ? send(lastAsked.text, lastAsked.activeNote, false) : Promise.resolve()),
    closeNotice: () => {
      setProblem(null);
      if (!problem && last) setClosed(last.id);
    },
    stop: async () => {
      if (!chatId || !running) return;
      try {
        await stopAiAnswer(chatId, running.id);
        if (lastAsked?.role === "user") setDraft(now => (now.text === "" ? { ...now, text: lastAsked.text } : now));
      } catch (error) {
        fail("Not stopped", error);
      }
    },
    answer: async (approvalId: string, choiceId: string) => {
      if (!chatId) return;
      try {
        await answerAiApproval(chatId, approvalId, choiceId);
      } catch (error) {
        // Another browser was quicker, and what it chose is told.
        if (!(error instanceof AiChatError && error.status === 409)) fail("Not answered", error);
      }
    },
  };
}

export type ShownChat = ReturnType<typeof useChat>;
export type { AiChat };

const noSubscription = () => () => {};
const noFeed = () => NO_FEED;
